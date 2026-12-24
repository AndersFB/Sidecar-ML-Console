import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { idbGet, idbSet } from '../utils/idb';
import { useStoredMediaUrls } from '../utils/useStoredMedia';

function Broken(): never {
  throw new Error('saved value was not a list');
}

describe('ErrorBoundary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('shows a message instead of a blank page, and Reset clears only the console data', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('sidecar.chat.history', '{"broken":true}');
    localStorage.setItem('sidecar.baseUrl', 'http://phone.test:8080');
    localStorage.setItem('other.app', 'keep me');
    await idbSet('sidecar.imagegen.images', 'not a list');
    const onReset = vi.fn();

    render(
      <ErrorBoundary onReset={onReset}>
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.getByText('Something went wrong in the console.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reset saved data' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, reset' }));

    await waitFor(() => expect(onReset).toHaveBeenCalled());
    expect(localStorage.getItem('sidecar.chat.history')).toBeNull();
    expect(localStorage.getItem('sidecar.baseUrl')).toBeNull();
    expect(localStorage.getItem('other.app')).toBe('keep me');
    expect(await idbGet('sidecar.imagegen.images')).toBeUndefined();
  });
});

describe('useStoredMediaUrls', () => {
  it('treats a stored value that is not a list as empty', async () => {
    await idbSet('t.media.list', { not: 'a list' });
    // A render error unmounts the tree; React also reports it to window.
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener('error', onError);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    function Gallery() {
      const [urls] = useStoredMediaUrls('t.media.list');
      return <p data-testid="count">{urls.length}</p>;
    }
    try {
      render(<Gallery />);
      // Give hydration time to land; a non-list used to throw on `.map`.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(errors).toEqual([]);
      expect(screen.getByTestId('count')).toHaveTextContent('0');
    } finally {
      window.removeEventListener('error', onError);
    }
  });
});
