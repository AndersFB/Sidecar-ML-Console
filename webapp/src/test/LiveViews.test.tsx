import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FaceBroadcastView, LiveFaceView } from '../components/LiveFaceView';
import { LiveVoiceView, VoiceBroadcastView } from '../components/LiveVoiceView';
import { ConnectionProvider, useConnection } from '../state/ConnectionContext';
import { installCameraStubs, removeCameraStubs } from './cameraStubs';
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

    // Same phone under a new connection snapshot: the view reconnects.
    act(() => connection.setBaseUrl(`${BASE}/`));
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

