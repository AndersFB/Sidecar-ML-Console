import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CopyButton } from '../components/Primitives';

describe('CopyButton', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('says Copied only once the clipboard write succeeds', async () => {
    let finish!: () => void;
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    render(<CopyButton text="hello" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await Promise.resolve();
    expect(screen.queryByText('Copied ✓')).not.toBeInTheDocument();
    finish();
    expect(await screen.findByText('Copied ✓')).toBeInTheDocument();
  });

  it('says the copy failed when the clipboard refuses', async () => {
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    render(<CopyButton text="hello" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText('Copy failed')).toBeInTheDocument();
    expect(screen.queryByText('Copied ✓')).not.toBeInTheDocument();
  });
});
