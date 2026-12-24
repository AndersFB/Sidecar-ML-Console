import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AudioInput } from '../components/AudioInput';
import { ImageDropzone } from '../components/ImageDropzone';

// A browser fires no change event when the input already holds the chosen
// file, so picking the same file again did nothing. The input is emptied after
// each pick; jsdom fires change regardless, so the test checks the reset.
describe('file inputs can pick the same file twice', () => {
  it('AudioInput empties its input after a pick', async () => {
    const onAudio = vi.fn();
    render(<AudioInput audio={null} onAudio={onAudio} />);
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

describe('ImageDropzone accepts iPhone photos without a MIME type', () => {
  // Chrome/Firefox on Windows and Linux report .heic files with type "";
  // the drop was ignored with no message although the phone decodes HEIC.
  it('takes a dropped .heic with an empty type, still skips non-images', () => {
    const onPick = vi.fn();
    render(<ImageDropzone onPick={onPick} />);
    const zone = screen.getByTestId('image-input').parentElement as HTMLElement;
    const heic = new File(['ftypheic'], 'IMG_0001.HEIC', { type: '' });
    fireEvent.drop(zone, { dataTransfer: { files: [heic] } });
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ file: heic }));

    onPick.mockClear();
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'notes.txt', { type: '' })] } });
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'a.pdf', { type: 'application/pdf' })] } });
    expect(onPick).not.toHaveBeenCalled();
  });
});
