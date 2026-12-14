import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import { ConnectionProvider } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';
import { DEFAULT_VOICE_PARAMETERS } from '../api/types';
import { hasFieldsOf } from '../utils/usePersistentState';
import { MicRecorder, MicStreamer } from '../utils/recorder';

describe('saved effect parameters', () => {
  it('rejects an object missing a field or holding a wrong type', () => {
    const guard = hasFieldsOf(DEFAULT_VOICE_PARAMETERS);
    expect(guard({ ...DEFAULT_VOICE_PARAMETERS })).toBe(true);
    const { throat: _dropped, ...older } = DEFAULT_VOICE_PARAMETERS;
    expect(guard(older)).toBe(false);
    expect(guard({ ...DEFAULT_VOICE_PARAMETERS, rate: 'fast' })).toBe(false);
    expect(guard({ ...DEFAULT_VOICE_PARAMETERS, rate: null })).toBe(false);
    expect(guard('x')).toBe(false);
  });

  it('opens the voice panel when a saved object lacks a formatted field', async () => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
    const { pitch_cents: _dropped, ...older } = DEFAULT_VOICE_PARAMETERS;
    localStorage.setItem('sidecar.voicefx.parameters', JSON.stringify(older));
    render(
      <ConnectionProvider>
        <App />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
    // Before, `value.toFixed` on the missing field threw during render.
    await userEvent.click(screen.getByRole('button', { name: /Voice Changer/ }));
    expect(await screen.findByRole('button', { name: 'Transform' })).toBeInTheDocument();
  });
});

describe('microphone recorder', () => {
  const realMedia = navigator.mediaDevices;
  const realContext = globalThis.AudioContext;
  let trackStop: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    trackStop = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: trackStop }] }) },
    });
  });
  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: realMedia });
    globalThis.AudioContext = realContext;
  });

  it('a second Stop while the first is closing rejects instead of returning an empty clip', async () => {
    const recorder = new MicRecorder();
    const internals = recorder as unknown as { context: unknown; chunks: Float32Array[] };
    internals.context = {
      sampleRate: 16000,
      close: () => new Promise<void>((resolve) => setTimeout(resolve, 5)),
    };
    internals.chunks = [new Float32Array([0.1, 0.2])];
    const first = recorder.stop();
    // Before, the context stayed set until close() resolved.
    await expect(recorder.stop()).rejects.toThrow('Not recording');
    const clip = await first;
    expect(clip.size).toBeGreaterThan(44);
  });

  it.each([
    ['MicRecorder', () => new MicRecorder()],
    ['MicStreamer', () => new MicStreamer(() => {})],
  ])('%s releases the mic when setup fails after the prompt', async (_name, make) => {
    globalThis.AudioContext = vi.fn(() => {
      throw new Error('no audio');
    }) as unknown as typeof AudioContext;
    await expect(make().start()).rejects.toThrow('no audio');
    expect(trackStop).toHaveBeenCalled();
  });
});
