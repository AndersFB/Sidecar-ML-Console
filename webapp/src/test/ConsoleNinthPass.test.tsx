import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveSocket } from '../api/liveStream';
import { PcmPlayer } from '../utils/pcm';
import { isWebUrl } from '../utils/url';

describe('isWebUrl', () => {
  it('accepts only http(s) links', () => {
    expect(isWebUrl('https://music.apple.com/x')).toBe(true);
    expect(isWebUrl('HTTP://example.test')).toBe(true);
    // Before, any string from the answer became a clickable href.
    expect(isWebUrl('javascript:alert(1)')).toBe(false);
    expect(isWebUrl('data:text/html,hi')).toBe(false);
    expect(isWebUrl(null)).toBe(false);
  });
});

class BufferingSocket {
  static instances: BufferingSocket[] = [];
  static readonly OPEN = 1;
  readyState = 1;
  binaryType = '';
  bufferedAmount = 0;
  sent: unknown[] = [];
  onmessage = null;
  onerror = null;
  onclose = null;
  constructor(public url: string) {
    BufferingSocket.instances.push(this);
  }
  send(data: unknown) {
    this.sent.push(data);
  }
  close() {}
}

describe('LiveSocket backpressure', () => {
  beforeEach(() => {
    BufferingSocket.instances = [];
    vi.stubGlobal('WebSocket', BufferingSocket);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('skips media while the send queue is backed up', () => {
    const socket = new LiveSocket('ws://phone.test/v1/voice/stream', {});
    const fake = BufferingSocket.instances[0];
    expect(socket.sendMedia(new Uint8Array(4))).toBe(true);
    fake.bufferedAmount = LiveSocket.MAX_BUFFERED_BYTES + 1;
    // Before, every frame was queued however far behind the link was. The
    // caller learns it was skipped (the face loop must not wait for a reply).
    expect(socket.sendMedia(new Uint8Array(4))).toBe(false);
    fake.bufferedAmount = 0;
    expect(socket.sendMedia(new Uint8Array(4))).toBe(true);
    expect(fake.sent).toHaveLength(2);
  });
});

describe('PcmPlayer after a stall', () => {
  const starts: number[] = [];
  beforeEach(() => {
    starts.length = 0;
    class FakeContext {
      static state = 'running';
      state = FakeContext.state;
      currentTime = 0;
      destination = {};
      resume() {
        return Promise.resolve();
      }
      close() {
        return Promise.resolve();
      }
      createBuffer(_channels: number, length: number, rate: number) {
        return { duration: length / rate, copyToChannel() {} };
      }
      createBufferSource() {
        return {
          buffer: null,
          onended: null,
          connect() {},
          disconnect() {},
          stop() {},
          start(at: number) {
            starts.push(at);
          },
        };
      }
    }
    vi.stubGlobal('AudioContext', FakeContext);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps scheduling while the context waits for a gesture', () => {
    const Context = globalThis.AudioContext as unknown as { state: string };
    Context.state = 'suspended';
    const player = new PcmPlayer(16_000);
    for (let i = 0; i < 30; i += 1) player.push(new Float32Array(1_600));
    Context.state = 'running';
    expect(starts).toHaveLength(30);
  });

  it('drops a burst instead of falling seconds behind', () => {
    const player = new PcmPlayer(16_000);
    // 3 s of backlog arriving at once, in 0.1 s chunks.
    for (let i = 0; i < 30; i += 1) player.push(new Float32Array(1_600));
    // Before, all 30 were scheduled, the last 3 s ahead of the playhead.
    expect(starts.length).toBeLessThan(10);
    expect(Math.max(...starts)).toBeLessThanOrEqual(PcmPlayer.MAX_AHEAD_S + 0.1);
  });
});
