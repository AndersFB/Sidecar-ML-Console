import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AudioInput } from '../components/AudioInput';
import { CapabilityGate } from '../state/PanelAvailability';

// The real MicRecorder over a fake mic whose permission prompt the test answers.
const track = { stop: vi.fn() };
let grant!: () => void;
const getUserMedia = vi.fn(
  () =>
    new Promise<MediaStream>((resolve) => {
      grant = () => resolve({ getTracks: () => [track] } as unknown as MediaStream);
    }),
);
const contexts: unknown[] = [];

class FakeAudioContext {
  sampleRate = 48000;
  destination = {};
  audioWorklet = { addModule: () => Promise.resolve() };
  constructor() {
    contexts.push(this);
  }
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  close() {
    return Promise.resolve();
  }
}

class FakeWorkletNode {
  port = { onmessage: null };
  disconnect() {}
}

const recordButton = () => screen.getByRole('button', { name: '● Record microphone' });

describe('AudioInput while the permission prompt is up', () => {
  beforeEach(() => {
    track.stop.mockClear();
    getUserMedia.mockClear();
    contexts.length = 0;
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'mediaDevices');
    vi.unstubAllGlobals();
  });

  it('ignores a second click instead of starting a second recorder', async () => {
    render(<AudioInput audio={null} onAudio={() => {}} />);
    fireEvent.click(recordButton());
    fireEvent.click(recordButton());
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(recordButton()).toBeDisabled();

    await act(async () => grant());
    expect(await screen.findByRole('button', { name: '■ Stop recording' })).toBeEnabled();
  });

  it('releases the mic once the prompt is answered after an unmount', async () => {
    const { unmount } = render(<AudioInput audio={null} onAudio={() => {}} />);
    fireEvent.click(recordButton());
    unmount();
    await act(async () => grant());
    expect(track.stop).toHaveBeenCalled();
    expect(contexts).toHaveLength(0);
  });

  it('releases the mic when the panel greys out during the prompt', async () => {
    const tree = (unavailable: boolean) => (
      <CapabilityGate unavailable={unavailable}>
        <AudioInput audio={null} onAudio={() => {}} />
      </CapabilityGate>
    );
    const { rerender } = render(tree(false));
    fireEvent.click(recordButton());
    rerender(tree(true));
    await act(async () => grant());

    expect(track.stop).toHaveBeenCalled();
    expect(contexts).toHaveLength(0);
    // Back to idle (not recording) once the panel is available again.
    rerender(tree(false));
    await waitFor(() => expect(recordButton()).toBeEnabled());
    expect(screen.queryByText(/Microphone unavailable/)).not.toBeInTheDocument();
  });
});
