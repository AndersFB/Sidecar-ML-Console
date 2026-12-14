import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  CONNECTION_LOST_MESSAGE,
  LiveSocket,
  liveSocketUrl,
  ReconnectingLiveSocket,
  RECONNECT_ATTEMPT_TIMEOUT_MS,
  RECONNECT_DELAYS_MS,
  STABLE_SESSION_MS,
  streamUrl,
  voiceParametersMessage,
  faceParametersMessage,
} from '../api/liveStream';
import { floatToPcm16, pcm16ToFloat } from '../utils/pcm';

const CONFIG = { baseUrl: 'http://phone.test:8080' };
const AUTHED = { baseUrl: 'http://phone.test:8080', token: 'sekrit' };

/**
 * The streaming routes are the only place the console sends a token as a query
 * parameter, so both halves of that decision are pinned here: it is present on
 * these paths, and it is the reason `ws://` has to be built by hand rather than
 * reusing `request()`.
 */
describe('streaming URLs', () => {
  it('builds a plain URL when no token is set', () => {
    expect(streamUrl(CONFIG, '/v1/face/broadcast')).toBe(
      'http://phone.test:8080/v1/face/broadcast',
    );
  });

  it('carries the token as ?token= — a browser cannot set a header here', () => {
    const url = new URL(streamUrl(AUTHED, '/v1/face/broadcast', { preset: 'cartoon' })!);
    expect(url.searchParams.get('preset')).toBe('cartoon');
    expect(url.searchParams.get('token')).toBe('sekrit');
  });

  it('drops undefined query values rather than sending "undefined"', () => {
    const url = new URL(streamUrl(CONFIG, '/v1/voice/broadcast', { preset: undefined })!);
    expect(url.searchParams.has('preset')).toBe(false);
  });

  it('switches http to ws for the socket routes', () => {
    expect(liveSocketUrl(CONFIG, '/v1/voice/stream')).toBe(
      'ws://phone.test:8080/v1/voice/stream',
    );
    expect(liveSocketUrl({ baseUrl: 'https://phone.test' }, '/v1/face/stream')).toBe(
      'wss://phone.test/v1/face/stream',
    );
  });

  it.each(['http://', 'ftp://x', 'not a url', ''])(
    'returns null instead of throwing for the address %j',
    (baseUrl) => {
      expect(streamUrl({ baseUrl }, '/v1/face/broadcast')).toBeNull();
      expect(liveSocketUrl({ baseUrl }, '/v1/face/stream')).toBeNull();
    },
  );
});

describe('PCM16 framing', () => {
  it('round-trips samples within 16-bit precision', () => {
    const input = new Float32Array([0, 0.5, -0.5, 0.999]);
    const output = pcm16ToFloat(floatToPcm16(input));
    expect(output.length).toBe(input.length);
    for (let i = 0; i < input.length; i += 1) {
      expect(output[i]).toBeCloseTo(input[i], 4);
    }
  });

  it('clamps out-of-range samples instead of wrapping around', () => {
    const output = pcm16ToFloat(floatToPcm16(new Float32Array([2, -2])));
    expect(output[0]).toBeGreaterThan(0.99);
    expect(output[1]).toBeLessThan(-0.99);
  });

  it('ignores a trailing odd byte rather than over-reading the last sample', () => {
    expect(pcm16ToFloat(new ArrayBuffer(5)).length).toBe(2);
  });
});

/** Minimal stand-in — MSW does not intercept WebSockets. */
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static readonly OPEN = 1;
  readyState = 1;
  binaryType = '';
  sent: (string | ArrayBuffer | Uint8Array)[] = [];
  closed = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer | Uint8Array) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.onclose?.();
  }

  emitText(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  emitBinary(data: ArrayBuffer) {
    this.onmessage?.({ data } as MessageEvent);
  }
}

describe('LiveSocket', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('surfaces the ready frame and its session id', () => {
    const onReady = vi.fn();
    new LiveSocket('ws://phone.test/v1/voice/stream', { onReady });
    FakeWebSocket.instances[0].emitText({ type: 'ready', session: 'abc' });
    expect(onReady).toHaveBeenCalledWith('abc');
  });

  it('reports an error frame as a server error, not a socket failure', () => {
    const onError = vi.fn();
    const onServerError = vi.fn();
    new LiveSocket('ws://phone.test/v1/face/stream', { onError, onServerError });
    FakeWebSocket.instances[0].emitText({
      type: 'error',
      message: 'Another client is already streaming face.',
    });
    expect(onServerError).toHaveBeenCalledWith('Another client is already streaming face.');
    expect(onError).not.toHaveBeenCalled();
  });

  it('routes binary frames to onMedia and leaves them untouched', () => {
    const onMedia = vi.fn();
    new LiveSocket('ws://phone.test/v1/face/stream', { onMedia });
    const frame = new ArrayBuffer(8);
    FakeWebSocket.instances[0].emitBinary(frame);
    expect(onMedia).toHaveBeenCalledWith(frame);
  });

  it('re-sends the last control frame so a paused stream is not reaped at 30s', () => {
    const socket = new LiveSocket('ws://phone.test/v1/voice/stream', {});
    const fake = FakeWebSocket.instances[0];
    socket.send({ type: 'parameters', parameters: { pitch_cents: -800 } });
    expect(fake.sent).toHaveLength(1);

    vi.advanceTimersByTime(10_000);
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[1]).toBe(fake.sent[0]);
  });

  it('stops the keepalive when closed, so nothing fires after teardown', () => {
    const socket = new LiveSocket('ws://phone.test/v1/voice/stream', {});
    const fake = FakeWebSocket.instances[0];
    socket.send({ type: 'parameters', parameters: {} });
    socket.close();

    vi.advanceTimersByTime(60_000);
    expect(fake.sent).toHaveLength(1);
    expect(fake.closed).toBe(true);
  });

  it('does not emit onClose twice when the caller closes first', () => {
    const onClose = vi.fn();
    const socket = new LiveSocket('ws://phone.test/v1/voice/stream', { onClose });
    socket.close();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('ReconnectingLiveSocket', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const latest = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  /** The phone or the network ends the socket (not the caller). */
  const drop = (fake: FakeWebSocket) => fake.onclose?.();

  it('waits 1, 2, 4, 8, 8, 8, 8 s between attempts — past the 30 s idle reap', () => {
    expect([...RECONNECT_DELAYS_MS]).toEqual([1000, 2000, 4000, 8000, 8000, 8000, 8000]);
    expect(RECONNECT_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)).toBeGreaterThan(30_000);
    const onReconnecting = vi.fn();
    new ReconnectingLiveSocket('ws://phone.test/v1/voice/stream', { onReconnecting });
    latest().emitText({ type: 'ready' });
    drop(latest());
    for (const [index, delay] of RECONNECT_DELAYS_MS.entries()) {
      expect(onReconnecting).toHaveBeenLastCalledWith(index + 1);
      vi.advanceTimersByTime(delay - 1);
      expect(FakeWebSocket.instances).toHaveLength(index + 1);
      vi.advanceTimersByTime(1);
      expect(FakeWebSocket.instances).toHaveLength(index + 2);
      drop(latest());
    }
  });

  it('treats a socket error on a live session as part of the drop, not a stop', () => {
    const onStop = vi.fn();
    const onReconnecting = vi.fn();
    new ReconnectingLiveSocket('ws://phone.test/v1/voice/stream', { onStop, onReconnecting });
    latest().emitText({ type: 'ready' });
    latest().onerror?.();
    drop(latest());
    expect(onStop).not.toHaveBeenCalled();
    expect(onReconnecting).toHaveBeenCalledWith(1);
  });

  it('starts the attempt count over after a successful reconnect', () => {
    const onReconnecting = vi.fn();
    const onReady = vi.fn();
    new ReconnectingLiveSocket('ws://phone.test/v1/face/stream', { onReconnecting, onReady });
    latest().emitText({ type: 'ready' });
    drop(latest());
    vi.advanceTimersByTime(1000);
    drop(latest());
    vi.advanceTimersByTime(2000);
    latest().emitText({ type: 'ready' });
    expect(onReady).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(STABLE_SESSION_MS);
    drop(latest());
    expect(onReconnecting).toHaveBeenLastCalledWith(1);
  });

  it('keeps backing off when each reconnect drops right after ready', () => {
    const onReconnecting = vi.fn();
    const onStop = vi.fn();
    new ReconnectingLiveSocket('ws://phone.test/v1/face/stream', { onReconnecting, onStop });
    latest().emitText({ type: 'ready' });
    drop(latest());
    for (const [index, delay] of RECONNECT_DELAYS_MS.entries()) {
      expect(onReconnecting).toHaveBeenLastCalledWith(index + 1);
      vi.advanceTimersByTime(delay);
      latest().emitText({ type: 'ready' });
      drop(latest());
    }
    expect(onStop).toHaveBeenCalledWith(CONNECTION_LOST_MESSAGE);
  });

  it('counts a reconnect refused with an error frame as a failed attempt, without surfacing it', () => {
    const onStop = vi.fn();
    const onServerError = vi.fn();
    const onReconnecting = vi.fn();
    new ReconnectingLiveSocket('ws://phone.test/v1/face/stream', { onStop, onServerError, onReconnecting });
    latest().emitText({ type: 'ready' });
    drop(latest());
    vi.advanceTimersByTime(1000);
    latest().emitText({ type: 'error', message: 'Another client is already streaming face.' });
    drop(latest());
    expect(onStop).not.toHaveBeenCalled();
    expect(onServerError).not.toHaveBeenCalled();
    expect(onReconnecting).toHaveBeenLastCalledWith(2);
  });

  it('stops with the error frame when the first connect is refused', () => {
    const onStop = vi.fn();
    new ReconnectingLiveSocket('ws://phone.test/v1/face/stream', { onStop });
    latest().emitText({ type: 'error', message: 'Another client is already streaming face.' });
    drop(latest());
    vi.advanceTimersByTime(60_000);
    expect(onStop).toHaveBeenCalledWith('Another client is already streaming face.');
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('gives up with the phone\'s last refusal when every attempt was refused', () => {
    const onStop = vi.fn();
    new ReconnectingLiveSocket('ws://phone.test/v1/face/stream', { onStop });
    latest().emitText({ type: 'ready' });
    drop(latest());
    for (const delay of RECONNECT_DELAYS_MS) {
      vi.advanceTimersByTime(delay);
      latest().emitText({ type: 'error', message: 'Another client is already streaming face.' });
      drop(latest());
    }
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledWith('Another client is already streaming face.');
  });

  it('reconnects after a silent drop that follows an old, non-fatal error frame', () => {
    const onStop = vi.fn();
    const onReconnecting = vi.fn();
    new ReconnectingLiveSocket('ws://phone.test/v1/voice/stream', { onStop, onReconnecting });
    latest().emitText({ type: 'ready' });
    // A rejected parameter: the stream stays open and nothing else arrives.
    latest().emitText({ type: 'error', message: 'Unknown preset' });
    vi.advanceTimersByTime(5000);
    drop(latest());
    expect(onStop).not.toHaveBeenCalled();
    expect(onReconnecting).toHaveBeenCalledWith(1);
  });

  it('still stops with the error frame when the close follows it at once', () => {
    const onStop = vi.fn();
    new ReconnectingLiveSocket('ws://phone.test/v1/voice/stream', { onStop });
    latest().emitText({ type: 'ready' });
    latest().emitText({ type: 'error', message: 'Session idle for 30 s.' });
    drop(latest());
    expect(onStop).toHaveBeenCalledWith('Session idle for 30 s.');
  });

  it('counts a reconnect attempt that hangs as failed after the attempt timeout', () => {
    expect(RECONNECT_ATTEMPT_TIMEOUT_MS).toBe(5000);
    const onReconnecting = vi.fn();
    const onStop = vi.fn();
    new ReconnectingLiveSocket('ws://phone.test/v1/face/stream', { onReconnecting, onStop });
    latest().emitText({ type: 'ready' });
    drop(latest());
    vi.advanceTimersByTime(1000);
    const hanging = latest();
    expect(FakeWebSocket.instances).toHaveLength(2);

    vi.advanceTimersByTime(4999);
    expect(hanging.closed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(hanging.closed).toBe(true);
    expect(onReconnecting).toHaveBeenLastCalledWith(2);
    vi.advanceTimersByTime(2000);
    expect(FakeWebSocket.instances).toHaveLength(3);

    // An attempt that claims the slot in time is not cut off.
    latest().emitText({ type: 'ready' });
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(3);
    expect(onStop).not.toHaveBeenCalled();
  });

  it('stops without retrying when the session never went live', () => {
    const onStop = vi.fn();
    new ReconnectingLiveSocket('ws://phone.test/v1/face/stream', { onStop });
    drop(latest());
    vi.advanceTimersByTime(60_000);
    expect(onStop).toHaveBeenCalledWith(CONNECTION_LOST_MESSAGE);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('close() during the backoff cancels the pending attempt', () => {
    const onStop = vi.fn();
    const socket = new ReconnectingLiveSocket('ws://phone.test/v1/face/stream', { onStop });
    latest().emitText({ type: 'ready' });
    drop(latest());
    socket.close();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(onStop).not.toHaveBeenCalled();
  });
});

/**
 * `/v1/voice/stream` merges a `parameters` frame into the current state: a
 * missing key keeps its value. The console sends whole sets, so an unset preset
 * name must go out as an explicit null or the previous one would stick.
 */
describe('voiceParametersMessage', () => {
  const base = { pitch_cents: -500, rate: 1, brightness: -0.4, throat: 0.35, distortion: 0, reverb: 0, gain_db: 0 };

  it('sends unset preset names as explicit nulls', () => {
    const frame = JSON.parse(JSON.stringify(voiceParametersMessage(base)));
    expect(frame).toEqual({
      type: 'parameters',
      parameters: { ...base, distortion_preset: null, reverb_preset: null },
    });
  });

  it('keeps preset names that are set', () => {
    const frame = voiceParametersMessage({ ...base, reverb: 0.35, reverb_preset: 'largeRoom' });
    expect(frame.parameters.reverb_preset).toBe('largeRoom');
    expect(frame.parameters.distortion_preset).toBeNull();
  });
});

/**
 * `/v1/face/stream` merges the same way, so an unset style must go out as an
 * explicit null or a previous preset's style would stick on the phone.
 */
describe('faceParametersMessage', () => {
  const base = {
    eye_size: 0.75, nose_width: -0.4, mouth_size: 0.35, chin_length: 0, face_width: 0, swirl: 0,
    smoothing: 0, warmth: 0, brightness: 0, saturation: 0,
    style_amount: 1, mask_to_face: true, mask_feather: 0.5, mask_expand: 0.08,
  };

  it('sends an unset style as an explicit null and every other field as is', () => {
    const frame = JSON.parse(JSON.stringify(faceParametersMessage(base)));
    expect(frame).toEqual({ type: 'parameters', parameters: { ...base, style: null } });
  });

  it('keeps a style that is set', () => {
    expect(faceParametersMessage({ ...base, style: 'comic' }).parameters.style).toBe('comic');
  });
});
