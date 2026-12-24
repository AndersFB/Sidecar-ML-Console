import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AudioInput } from '../components/AudioInput';
import { ClearButton, ConfirmButton } from '../components/ConfirmButton';
import { MicRecorder } from '../utils/recorder';

const button = (name: string) => screen.getByRole('button', { name });

describe('ConfirmButton', () => {
  it('acts only after Yes', async () => {
    const onClear = vi.fn();
    render(<ClearButton onClear={onClear} />);
    await userEvent.click(button('Clear'));
    expect(onClear).not.toHaveBeenCalled();
    expect(screen.getByRole('group', { name: 'Clear this panel?' })).toBeInTheDocument();
    await userEvent.click(button('Yes, clear'));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(button('Clear')).toBeInTheDocument();
  });

  it('Cancel, Escape and a second Enter all keep the data and return the focus', async () => {
    const onClear = vi.fn();
    render(<ClearButton onClear={onClear} />);
    await userEvent.click(button('Clear'));
    await userEvent.click(button('Cancel'));
    expect(button('Clear')).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(button('Cancel')).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(button('Clear')).toHaveFocus();
    await userEvent.keyboard('{Enter}{Enter}');
    expect(button('Clear')).toHaveFocus();
    expect(onClear).not.toHaveBeenCalled();
  });

  it('drops an open question when the button is disabled', async () => {
    const { rerender } = render(<ClearButton onClear={() => {}} />);
    await userEvent.click(button('Clear'));
    rerender(<ClearButton onClear={() => {}} disabled />);
    expect(button('Clear')).toBeDisabled();
    rerender(<ClearButton onClear={() => {}} />);
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
  });

  it('acts at once when there is nothing to lose', async () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmButton question="Sure?" confirmLabel="Yes" onConfirm={onConfirm} needed={false}>
        Go
      </ConfirmButton>,
    );
    await userEvent.click(button('Go'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('is what every panel uses for Clear', () => {
    const panels = path.join(process.cwd(), 'src/panels');
    for (const file of readdirSync(panels).filter((name) => name.endsWith('.tsx'))) {
      expect(readFileSync(path.join(panels, file), 'utf8'), file).not.toMatch(/onClick=\{clear\w*\}/);
    }
  });
});

describe('AudioInput with a recording', () => {
  it('asks before recording over it, but not over a chosen file', async () => {
    const start = vi.spyOn(MicRecorder.prototype, 'start').mockResolvedValue();
    vi.spyOn(MicRecorder.prototype, 'stop').mockResolvedValue(new Blob(['wav']));
    vi.spyOn(MicRecorder.prototype, 'isRecording', 'get').mockReturnValue(true);
    render(<AudioInput onAudio={() => {}} />);

    await userEvent.click(button('● Record microphone'));
    await userEvent.click(await screen.findByRole('button', { name: '■ Stop recording' }));
    await userEvent.click(await screen.findByRole('button', { name: '● Record microphone' }));
    expect(start).toHaveBeenCalledTimes(1);
    await userEvent.click(button('Yes, replace'));
    expect(start).toHaveBeenCalledTimes(2);
    await userEvent.click(await screen.findByRole('button', { name: '■ Stop recording' }));

    await screen.findByRole('button', { name: '● Record microphone' });
    await userEvent.upload(screen.getByTestId('audio-input'), new File(['x'], 'clip.wav', { type: 'audio/wav' }));
    await userEvent.click(button('● Record microphone'));
    expect(start).toHaveBeenCalledTimes(3);
    vi.restoreAllMocks();
  });
});
