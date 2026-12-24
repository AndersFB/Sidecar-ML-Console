import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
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
  afterEach(() => vi.restoreAllMocks());

  it('asks before recording over it, then hands the focus to Stop', async () => {
    const start = vi.spyOn(MicRecorder.prototype, 'start').mockResolvedValue();
    render(<AudioInput audio={new Blob(['wav'])} onAudio={() => {}} />);
    await userEvent.click(button('● Record microphone'));
    expect(start).not.toHaveBeenCalled();
    await userEvent.click(button('Yes, replace'));
    expect(start).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(button('■ Stop recording')).toHaveFocus());
  });

  it('does not ask over a chosen file, which the user still has', async () => {
    const start = vi.spyOn(MicRecorder.prototype, 'start').mockResolvedValue();
    render(<AudioInput audio={new File(['x'], 'clip.wav')} onAudio={() => {}} />);
    await userEvent.click(button('● Record microphone'));
    expect(start).toHaveBeenCalledTimes(1);
  });
});
