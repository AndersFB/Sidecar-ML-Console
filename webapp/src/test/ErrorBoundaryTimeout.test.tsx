import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ErrorBoundary, IDB_CLEAR_TIMEOUT_MS } from '../components/ErrorBoundary';

// indexedDB.open that never settles (another tab blocking it, say).
vi.mock('../utils/idb', () => ({ idbClear: () => new Promise<void>(() => {}) }));

function Broken(): never {
  throw new Error('boom');
}

describe('ErrorBoundary Reset when IndexedDB hangs', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('reloads anyway after the timeout', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers();
    localStorage.setItem('sidecar.chat.history', '{"broken":true}');
    const onReset = vi.fn();
    render(
      <ErrorBoundary onReset={onReset}>
        <Broken />
      </ErrorBoundary>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reset saved data' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, reset' }));

    await act(() => vi.advanceTimersByTimeAsync(IDB_CLEAR_TIMEOUT_MS - 1));
    expect(onReset).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('sidecar.chat.history')).toBeNull();
  });
});
