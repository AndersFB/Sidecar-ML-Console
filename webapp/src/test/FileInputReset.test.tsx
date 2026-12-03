import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AudioInput } from '../components/AudioInput';
import { ImageDropzone } from '../components/ImageDropzone';

// A browser fires no change event when the input already holds the chosen
// file, so picking the same file again did nothing. The input is emptied after
// each pick; jsdom fires change regardless, so the test checks the reset.
describe('file inputs can pick the same file twice', () => {
  it('AudioInput empties its input after a pick', async () => {
    const onAudio = vi.fn();
    render(<AudioInput onAudio={onAudio} />);
    const input = screen.getByTestId('audio-input') as HTMLInputElement;
    const file = new File(['RIFF'], 'clip.wav', { type: 'audio/wav' });

    await userEvent.upload(input, file);
    expect(onAudio).toHaveBeenCalledWith(file, 'clip.wav');
    expect(input.value).toBe('');
    await userEvent.upload(input, file);
    expect(onAudio).toHaveBeenCalledTimes(2);
  });

  it('ImageDropzone empties its input after a pick', async () => {
    const onPick = vi.fn();
    render(<ImageDropzone onPick={onPick} />);
    const input = screen.getByTestId('image-input') as HTMLInputElement;
    const file = new File(['png'], 'photo.png', { type: 'image/png' });

    await userEvent.upload(input, file);
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ file }));
    expect(input.value).toBe('');
  });
});
