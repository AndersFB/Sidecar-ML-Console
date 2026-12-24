import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { AudioInput } from '../components/AudioInput';
import { ChatPanel } from '../panels/ChatPanel';
import { ConnectionProvider } from '../state/ConnectionContext';
import { CapabilityGate } from '../state/PanelAvailability';
import { BASE } from './msw/handlers';
import { server } from './msw/server';

// A fake mic: no audio graph, just the recording state AudioInput reads.
const mic = vi.hoisted(() => ({ stop: vi.fn(), discard: vi.fn() }));
vi.mock('../utils/recorder', () => ({
  MicRecorder: class {
    private on = false;
    get isRecording() {
      return this.on;
    }
    async start() {
      this.on = true;
    }
    async stop() {
      this.on = false;
      mic.stop();
      return new Blob(['wav'], { type: 'audio/wav' });
    }
    discard() {
      this.on = false;
      mic.discard();
    }
  },
}));

describe('a greyed-out panel ends what its disabled Stop button would end', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
    mic.stop.mockClear();
    mic.discard.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stops a microphone recording and keeps the clip', async () => {
    const onAudio = vi.fn();
    const tree = (unavailable: boolean) => (
      <CapabilityGate unavailable={unavailable}>
        <AudioInput audio={null} onAudio={onAudio} />
      </CapabilityGate>
    );
    const { rerender } = render(tree(false));
    await userEvent.click(screen.getByRole('button', { name: '● Record microphone' }));
    expect(await screen.findByRole('button', { name: '■ Stop recording' })).toBeInTheDocument();

    rerender(tree(true));
    await waitFor(() => expect(mic.stop).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('button', { name: '● Record microphone' })).toBeInTheDocument();
    expect(onAudio).toHaveBeenCalledTimes(1);
  });

  it('aborts a streaming chat reply', async () => {
    // Record the signal the chat request was sent with.
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const chatSignal = () =>
      fetchSpy.mock.calls.find(([input]) => String(input).endsWith('/v1/chat/completions'))?.[1]
        ?.signal;
    // A stream that never ends on its own.
    server.use(
      http.post(`${BASE}/v1/chat/completions`, () =>
        new HttpResponse(new ReadableStream<Uint8Array>(), {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      ),
    );
    const tree = (unavailable: boolean) => (
      <ConnectionProvider>
        <CapabilityGate unavailable={unavailable}>
          <ChatPanel />
        </CapabilityGate>
      </ConnectionProvider>
    );
    const { rerender } = render(tree(false));
    await userEvent.type(screen.getByLabelText('Chat message'), 'hello');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(chatSignal()).toBeDefined();
    expect(chatSignal()?.aborted).toBe(false);

    rerender(tree(true));
    expect(chatSignal()?.aborted).toBe(true);
  });
});

describe('dropping a file on a greyed-out panel', () => {
  it('is cancelled at the gate and never reaches the panel', () => {
    const onDrop = vi.fn();
    const onDragOver = vi.fn();
    render(
      <CapabilityGate unavailable>
        <div data-testid="drop-target" onDrop={onDrop} onDragOver={onDragOver} />
      </CapabilityGate>,
    );
    const target = screen.getByTestId('drop-target');
    // fireEvent returns false when the default action was prevented.
    expect(fireEvent.dragOver(target)).toBe(false);
    expect(fireEvent.drop(target)).toBe(false);
    expect(onDrop).not.toHaveBeenCalled();
    expect(onDragOver).not.toHaveBeenCalled();
  });

  it('still reaches the panel when it is available', () => {
    const onDrop = vi.fn();
    render(
      <CapabilityGate unavailable={false}>
        <div data-testid="drop-target" onDrop={onDrop} />
      </CapabilityGate>,
    );
    fireEvent.drop(screen.getByTestId('drop-target'));
    expect(onDrop).toHaveBeenCalledTimes(1);
  });
});
