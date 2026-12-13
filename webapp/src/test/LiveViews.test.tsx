import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FaceBroadcastView, LiveFaceView } from '../components/LiveFaceView';
import { LiveVoiceView, VoiceBroadcastView } from '../components/LiveVoiceView';
import { ConnectionProvider, useConnection } from '../state/ConnectionContext';
import { CapabilityGate } from '../state/PanelAvailability';
import { cameraTrack, installCameraStubs, removeCameraStubs } from './cameraStubs';
import { HttpResponse, http } from 'msw';
import { BASE } from './msw/handlers';
import { server } from './msw/server';

// jsdom has no AudioContext: a mic that starts at once and records nothing.
const micStop = vi.fn();
vi.mock('../utils/recorder', () => ({
  MicStreamer: class {
    sampleRate = 48000;
    start() {
      return Promise.resolve();
    }
    stop() {
      micStop();
    }
  },
}));

/** Minimal stand-in — MSW does not intercept WebSockets. */
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static readonly OPEN = 1;
  readyState = 1;
  binaryType = '';
  sent: unknown[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  ready() {
    this.onmessage?.({ data: JSON.stringify({ type: 'ready', session: 's' }) } as MessageEvent);
  }
  /** Closed from the phone's side or by the network. */
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
  get mediaFrames() {
    return this.sent.filter((data) => typeof data !== 'string').length;
  }
}

/** jsdom's Blob has no arrayBuffer(); hand the capture loop one that does. */
function framesWithBytes() {
  Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', {
    configurable: true,
    writable: true,
    value(callback: BlobCallback) {
      callback({ arrayBuffer: async () => new ArrayBuffer(4) } as Blob);
    },
  });
}

const latestSocket = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1];

let connection!: ReturnType<typeof useConnection>;
function Probe() {
  connection = useConnection();
  return null;
}

async function renderConnected(view: React.ReactNode) {
  const result = render(
    <ConnectionProvider>
      <Probe />
      {view}
    </ConnectionProvider>,
  );
  await waitFor(() => expect(connection.status).toBe('online'));
  return result;
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('sidecar.baseUrl', BASE);
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  micStop.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const parameters = {} as never;

describe('live views when the socket closes unexpectedly', () => {
  beforeEach(() => installCameraStubs());
  afterEach(() => {
    removeCameraStubs();
    vi.restoreAllMocks();
  });

  it('face: reports the lost connection so the view stops', async () => {
    const onError = vi.fn();
    await renderConnected(<LiveFaceView parameters={parameters} onError={onError} onClose={() => {}} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    act(() => latestSocket().drop());
    expect(onError).toHaveBeenCalledWith('Connection to the phone was lost.');
  });

  it("face: keeps the phone's own error rather than overwriting it", async () => {
    const onError = vi.fn();
    await renderConnected(<LiveFaceView parameters={parameters} onError={onError} onClose={() => {}} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    const socket = latestSocket();
    act(() => {
      socket.onmessage?.({ data: JSON.stringify({ type: 'error', message: 'Busy elsewhere' }) } as MessageEvent);
      socket.drop();
    });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('Busy elsewhere');
  });

  it('face: an error frame is shown in the view and the stream keeps running', async () => {
    // A rejected control frame (unknown preset, wrong type) leaves the
    // connection open; only a close ends the view.
    framesWithBytes();
    const onError = vi.fn();
    await renderConnected(<LiveFaceView parameters={parameters} onError={onError} onClose={() => {}} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    const socket = latestSocket();
    act(() => {
      socket.ready();
      socket.onmessage?.({ data: JSON.stringify({ type: 'error', message: 'Unknown preset' }) } as MessageEvent);
    });
    expect(screen.getByTestId('live-face-notice')).toHaveTextContent('Unknown preset');
    expect(onError).not.toHaveBeenCalled();
    expect(screen.getByTestId('live-face-status')).toHaveTextContent('live');
    expect(socket.readyState).toBe(1);
  });

  it('face: an error frame answering a frame frees the loop, and later media clears the notice', async () => {
    // The phone answers a frame it rejects with an error frame instead of
    // media; the loop waited for media forever.
    framesWithBytes();
    await renderConnected(<LiveFaceView parameters={parameters} onError={() => {}} onClose={() => {}} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    const socket = latestSocket();
    act(() => socket.ready());
    await waitFor(() => expect(socket.mediaFrames).toBe(1));
    // Give the loop time to (not) send again while the frame is outstanding.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(socket.mediaFrames).toBe(1);

    act(() => {
      socket.onmessage?.({ data: JSON.stringify({ type: 'error', message: 'Bad frame' }) } as MessageEvent);
    });
    expect(screen.getByTestId('live-face-notice')).toHaveTextContent('Bad frame');
    await waitFor(() => expect(socket.mediaFrames).toBeGreaterThan(1));

    act(() => socket.onmessage?.({ data: new ArrayBuffer(4) } as MessageEvent));
    expect(screen.queryByTestId('live-face-notice')).not.toBeInTheDocument();
  });

  it('voice: an error frame is shown in the view and the stream keeps running', async () => {
    const onError = vi.fn();
    await renderConnected(<LiveVoiceView parameters={parameters} onError={onError} onClose={() => {}} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    const socket = latestSocket();
    act(() => {
      socket.ready();
      socket.onmessage?.({ data: JSON.stringify({ type: 'error', message: 'Bad value' }) } as MessageEvent);
    });
    expect(screen.getByTestId('live-voice-notice')).toHaveTextContent('Bad value');
    expect(onError).not.toHaveBeenCalled();
    expect(screen.getByTestId('live-voice-status')).toHaveTextContent('live');
    expect(micStop).not.toHaveBeenCalled();

    // The phone ending the session after an error frame reports that error.
    act(() => socket.drop());
    expect(onError).toHaveBeenCalledWith('Bad value');
  });

  it('face: a socket failure (handshake refused) still stops the view', async () => {
    const onError = vi.fn();
    await renderConnected(<LiveFaceView parameters={parameters} onError={onError} onClose={() => {}} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    act(() => latestSocket().onerror?.());
    expect(onError).toHaveBeenCalledWith('Could not reach the phone’s live stream.');
  });

  it('voice: reports the lost connection so the view stops and frees the mic', async () => {
    const onError = vi.fn();
    await renderConnected(<LiveVoiceView parameters={parameters} onError={onError} onClose={() => {}} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(0));
    act(() => latestSocket().drop());
    expect(onError).toHaveBeenCalledWith('Connection to the phone was lost.');
  });

  it('face: a reconnect starts sending frames again on the new socket', async () => {
    // A frame still "in flight" on the old socket blocked the new one forever.
    framesWithBytes();
    await renderConnected(<LiveFaceView parameters={parameters} onError={() => {}} onClose={() => {}} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
    const first = latestSocket();
    act(() => first.ready());
    await waitFor(() => expect(first.mediaFrames).toBeGreaterThan(0));

    // Same phone under a new connection snapshot (a token was added): the
    // view reconnects. (A trailing slash no longer makes a new snapshot — the
    // address is normalised without it.)
    act(() => connection.setToken('t'));
    await act(() => connection.connect());
    await waitFor(() => expect(FakeWebSocket.instances.length).toBe(2));
    const second = latestSocket();
    act(() => second.ready());
    await waitFor(() => expect(second.mediaFrames).toBeGreaterThan(0));
  });
});

describe('broadcast views', () => {
  // jsdom implements no media loading; the release path calls load().
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup(); // unmount while load() is still stubbed
    vi.restoreAllMocks();
  });

  const cases = [
    ['face', FaceBroadcastView, 'face-broadcast'],
    ['voice', VoiceBroadcastView, 'voice-broadcast'],
  ] as const;

  it.each(cases)('%s: a refused broadcast shows a readable message', async (_name, View, testId) => {
    const onError = vi.fn();
    await renderConnected(<View onError={onError} onClose={() => {}} />);
    fireEvent.error(screen.getByTestId(testId));
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/Allow broadcasts is on/));
  });

  it.each(cases)("%s: unmounting frees the phone's broadcast slot", async (_name, View, testId) => {
    const load = vi.mocked(HTMLMediaElement.prototype.load);
    const { unmount } = await renderConnected(<View onError={() => {}} onClose={() => {}} />);
    const element = screen.getByTestId(testId);
    expect(element).toHaveAttribute('src');
    unmount();
    expect(element).not.toHaveAttribute('src');
    // An <audio> only drops its connection on load().
    if (element instanceof HTMLMediaElement) expect(load).toHaveBeenCalled();
  });

  it.each(cases)('%s: plays under StrictMode and releases only on the real unmount', async (_name, View, testId) => {
    // StrictMode runs mount effects twice; the simulated cleanup used to strip
    // the src for good, so in `npm run dev` the broadcast never played.
    const { unmount } = await renderConnected(
      <StrictMode>
        <View onError={() => {}} onClose={() => {}} />
      </StrictMode>,
    );
    const element = screen.getByTestId(testId);
    expect(element.getAttribute('src')).toMatch(/\/v1\/(face|voice)\/broadcast/);
    unmount();
    expect(element).not.toHaveAttribute('src');
  });

  it.each(cases)('%s: changing the preset requests the new stream once', async (_name, View, testId) => {
    // Before, the old src's cleanup stripped the new src off the same element
    // and the setup put it back: the phone saw the new stream requested,
    // dropped and requested again, and its one slot could answer 409.
    const tree = (preset: string) => (
      <ConnectionProvider>
        <Probe />
        <View preset={preset} onError={() => {}} onClose={() => {}} />
      </ConnectionProvider>
    );
    const { rerender } = render(tree('robot'));
    await waitFor(() => expect(connection.status).toBe('online'));
    const removed: Element[] = [];
    const remove = Element.prototype.removeAttribute;
    vi.spyOn(Element.prototype, 'removeAttribute').mockImplementation(function (this: Element, name: string) {
      if (name === 'src') removed.push(this);
      return remove.call(this, name);
    });
    const before = screen.getByTestId(testId);
    rerender(tree('chipmunk'));
    const element = screen.getByTestId(testId);
    expect(element.getAttribute('src')).toMatch(/preset=chipmunk/);
    expect(removed).not.toContain(element);
    // ...and the old stream's element let go of its connection.
    expect(removed).toContain(before);
    expect(before).not.toHaveAttribute('src');
  });

  it.each(cases)('%s: an unusable address shows nothing instead of crashing', (_name, View, testId) => {
    localStorage.setItem('sidecar.baseUrl', 'ftp://x');
    server.use(http.get(/^ftp:/, () => HttpResponse.error()));
    render(
      <ConnectionProvider>
        <View onError={() => {}} onClose={() => {}} />
      </ConnectionProvider>,
    );
    expect(screen.queryByTestId(testId)).not.toBeInTheDocument();
    expect(screen.getByText(/Broadcasts are off by default/)).toBeInTheDocument();
  });
});

describe('a failed Connect to another address', () => {
  beforeEach(() => {
    installCameraStubs();
    framesWithBytes();
  });
  afterEach(() => {
    removeCameraStubs();
    vi.restoreAllMocks();
  });

  it('keeps the last good capabilities and leaves an open live view running', async () => {
    const onError = vi.fn();
    const onClose = vi.fn();
    await renderConnected(<LiveFaceView parameters={parameters} onError={onError} onClose={onClose} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
    const socket = latestSocket();
    act(() => socket.ready());
    const capabilities = connection.capabilities;
    expect(capabilities.length).toBeGreaterThan(0);

    server.use(http.get('http://typo.test:8080/health', () => HttpResponse.error()));
    act(() => connection.setBaseUrl('http://typo.test:8080'));
    await act(() => connection.connect());

    expect(connection.status).toBe('offline');
    expect(connection.error).toBeTruthy();
    expect(connection.capabilities).toBe(capabilities);
    expect(connection.connectedConfig?.baseUrl).toBe(BASE);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(socket.readyState).toBe(1);
    expect(onError).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});


/**
 * Stands in for the panels: an error or a close stops the view (unmounts it),
 * which is what releases the mic or camera.
 */
function Session({
  View,
  parameters: viewParameters = parameters,
  onError,
}: {
  View: typeof LiveVoiceView | typeof LiveFaceView;
  parameters?: never;
  onError: (message: string) => void;
}) {
  const [running, setRunning] = useState(true);
  if (!running) return <p>stopped</p>;
  return (
    <>
      <button onClick={() => setRunning(false)}>Stop</button>
      <View
        parameters={viewParameters}
        onError={(message) => {
          onError(message);
          setRunning(false);
        }}
        onClose={() => setRunning(false)}
      />
    </>
  );
}

const sentText = (socket: FakeWebSocket) =>
  socket.sent.filter((data): data is string => typeof data === 'string').map((data) => JSON.parse(data));

describe('live views reconnect after the connection drops', () => {
  beforeEach(() => {
    installCameraStubs();
    framesWithBytes();
  });
  afterEach(() => {
    vi.useRealTimers();
    removeCameraStubs();
    vi.restoreAllMocks();
  });

  /** Renders a live session, waits until it is live, then freezes time. */
  async function startLive(View: typeof LiveVoiceView | typeof LiveFaceView, onError = vi.fn()) {
    const result = await renderConnected(<Session View={View} onError={onError} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
    act(() => latestSocket().ready());
    vi.useFakeTimers();
    return { ...result, onError };
  }

  const notice = (kind: 'voice' | 'face') => screen.queryByTestId(`live-${kind}-notice`);

  it('voice: a drop keeps the mic, shows the attempt, and resends format and current parameters', async () => {
    const onError = vi.fn();
    const tree = (viewParameters: unknown) => (
      <ConnectionProvider>
        <Probe />
        <Session View={LiveVoiceView} parameters={viewParameters as never} onError={onError} />
      </ConnectionProvider>
    );
    const { rerender } = render(tree({ pitch_cents: 0 }));
    await waitFor(() => expect(connection.status).toBe('online'));
    await waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
    act(() => latestSocket().ready());
    vi.useFakeTimers();
    // Retuned after the first connect: the reconnect must send this, not the original.
    rerender(tree({ pitch_cents: -700 }));

    act(() => latestSocket().drop());
    expect(notice('voice')).toHaveTextContent('Connection lost — reconnecting… (attempt 1 of 7)');
    expect(screen.getByTestId('live-voice-status')).toHaveTextContent('Connecting');
    expect(onError).not.toHaveBeenCalled();
    expect(micStop).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(FakeWebSocket.instances).toHaveLength(2);
    const second = latestSocket();
    act(() => second.ready());
    const frames = sentText(second);
    expect(frames[0]).toEqual({ type: 'format', sample_rate: 48000 });
    expect(frames[1]).toMatchObject({ type: 'parameters', parameters: { pitch_cents: -700 } });
    expect(notice('voice')).not.toBeInTheDocument();
    expect(screen.getByTestId('live-voice-status')).toHaveTextContent('live');
  });

  it('voice: backs off 1, 2, 4, 8, 8, 8, 8 s, then stops with the lost message and frees the mic', async () => {
    const { onError } = await startLive(LiveVoiceView);
    act(() => latestSocket().drop());
    for (const [index, delay] of [1000, 2000, 4000, 8000, 8000, 8000, 8000].entries()) {
      const before = FakeWebSocket.instances.length;
      await act(() => vi.advanceTimersByTimeAsync(delay - 1));
      expect(FakeWebSocket.instances).toHaveLength(before);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(FakeWebSocket.instances).toHaveLength(before + 1);
      expect(onError).not.toHaveBeenCalled();
      // The attempt fails: the browser reports a socket error, then closes.
      act(() => {
        latestSocket().onerror?.();
        latestSocket().drop();
      });
      if (index < 6) {
        expect(notice('voice')).toHaveTextContent(`(attempt ${index + 2} of 7)`);
      }
    }
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('Connection to the phone was lost.');
    expect(micStop).toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(FakeWebSocket.instances).toHaveLength(8);
  });

  it('voice: Stop during the backoff cancels further attempts and frees the mic', async () => {
    await startLive(LiveVoiceView);
    act(() => latestSocket().drop());
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(micStop).toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('voice: a close after a fatal error frame stops without reconnecting', async () => {
    const { onError } = await startLive(LiveVoiceView);
    const socket = latestSocket();
    act(() => {
      socket.onmessage?.({
        data: JSON.stringify({ type: 'error', message: 'Another client is already streaming voice.' }),
      } as MessageEvent);
      socket.drop();
    });
    expect(onError).toHaveBeenCalledWith('Another client is already streaming voice.');
    expect(micStop).toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('face: a drop keeps the camera and resumes frames and parameters on the new socket', async () => {
    const { onError } = await startLive(LiveFaceView);
    const first = latestSocket();
    // A frame is in flight when the connection drops; it is never answered.
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(first.mediaFrames).toBe(1);
    act(() => first.drop());
    expect(notice('face')).toHaveTextContent('(attempt 1 of 7)');
    expect(cameraTrack.stop).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(1000));
    const second = latestSocket();
    expect(second).not.toBe(first);
    act(() => second.ready());
    expect(sentText(second)[0]).toEqual({ type: 'parameters', parameters: { style: null } });
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(second.mediaFrames).toBeGreaterThan(0);
    expect(notice('face')).not.toBeInTheDocument();
    expect(onError).not.toHaveBeenCalled();
  });

  it('face: gives up after seven failed attempts and releases the camera', async () => {
    const { onError } = await startLive(LiveFaceView);
    act(() => latestSocket().drop());
    for (const delay of [1000, 2000, 4000, 8000, 8000, 8000, 8000]) {
      await act(() => vi.advanceTimersByTimeAsync(delay));
      act(() => latestSocket().drop());
    }
    expect(onError).toHaveBeenCalledWith('Connection to the phone was lost.');
    expect(cameraTrack.stop).toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(8);
  });

  const refuse = (socket: FakeWebSocket, message: string) =>
    act(() => {
      socket.onmessage?.({ data: JSON.stringify({ type: 'error', message }) } as MessageEvent);
      socket.drop();
    });

  it('voice: a reconnect refused as slot-taken keeps backing off and resumes once the slot frees', async () => {
    // After a silent drop the phone holds the dead session's slot until its
    // 30 s idle reap, so early attempts are refused.
    const { onError } = await startLive(LiveVoiceView);
    act(() => latestSocket().drop());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    refuse(latestSocket(), 'Another client is already streaming voice.');
    expect(notice('voice')).toHaveTextContent('(attempt 2 of 7)');
    await act(() => vi.advanceTimersByTimeAsync(2000));
    refuse(latestSocket(), 'Another client is already streaming voice.');
    expect(notice('voice')).toHaveTextContent('(attempt 3 of 7)');
    expect(onError).not.toHaveBeenCalled();
    expect(micStop).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(FakeWebSocket.instances).toHaveLength(4);
    const resumed = latestSocket();
    act(() => resumed.ready());
    expect(sentText(resumed)[0]).toEqual({ type: 'format', sample_rate: 48000 });
    expect(screen.getByTestId('live-voice-status')).toHaveTextContent('live');
    expect(notice('voice')).not.toBeInTheDocument();
  });

  it('voice: the first connect refused as slot-taken still stops at once', async () => {
    const onError = vi.fn();
    await renderConnected(<Session View={LiveVoiceView} onError={onError} />);
    await waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
    vi.useFakeTimers();
    refuse(latestSocket(), 'Another client is already streaming voice.');
    expect(onError).toHaveBeenCalledWith('Another client is already streaming voice.');
    expect(micStop).toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("face: gives up with the phone's refusal when every attempt is refused, and releases the camera", async () => {
    const { onError } = await startLive(LiveFaceView);
    act(() => latestSocket().drop());
    for (const delay of [1000, 2000, 4000, 8000, 8000, 8000, 8000]) {
      await act(() => vi.advanceTimersByTimeAsync(delay));
      refuse(latestSocket(), 'Another client is already streaming face.');
    }
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('Another client is already streaming face.');
    expect(cameraTrack.stop).toHaveBeenCalled();
  });

  it('face: the panel greying out during the backoff stops the session', async () => {
    const tree = (unavailable: boolean) => (
      <ConnectionProvider>
        <Probe />
        <CapabilityGate unavailable={unavailable}>
          <Session View={LiveFaceView} onError={() => {}} />
        </CapabilityGate>
      </ConnectionProvider>
    );
    const { rerender } = render(tree(false));
    await waitFor(() => expect(connection.status).toBe('online'));
    await waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
    act(() => latestSocket().ready());
    vi.useFakeTimers();
    act(() => latestSocket().drop());

    rerender(tree(true));
    expect(screen.getByText('stopped')).toBeInTheDocument();
    expect(cameraTrack.stop).toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});
