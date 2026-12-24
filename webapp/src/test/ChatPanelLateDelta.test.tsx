import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import { ApiError } from '../api/client';
import { ConnectionProvider } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';

// A delta can land after Clear but before the abort reaches the stream. The
// real fetch path can't hold that gap open in jsdom, so streamChat is scripted.
const calls: { onDelta: (text: string) => void; finish: () => void }[] = [];
vi.mock('../api/sse', () => ({
  streamChat: (_config: unknown, _body: unknown, onDelta: (text: string) => void) => {
    if (calls.length === 0) {
      calls.push({ onDelta, finish: () => {} });
      return Promise.reject(new ApiError(400, 'context_length_exceeded', 'Too long.'));
    }
    return new Promise((resolve) => {
      calls.push({ onDelta, finish: () => resolve({ finishReason: 'stop' }) });
    });
  },
}));

describe('ChatPanel late delta after Clear', () => {
  beforeEach(() => {
    calls.length = 0;
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
    localStorage.setItem(
      'sidecar.chat.history',
      JSON.stringify(
        Array.from({ length: 8 }, (_, index) => ({
          role: index % 2 === 0 ? 'user' : 'assistant',
          content: `old ${index}`,
        })),
      ),
    );
  });

  it('does not note a trimmed fit for the conversation that was cleared', async () => {
    render(
      <ConnectionProvider>
        <App />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
    await userEvent.type(screen.getByLabelText('Chat message'), 'newest');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    // The first try overflowed; the trimmed retry is now streaming.
    await waitFor(() => expect(calls.length).toBe(2));

    await userEvent.click(screen.getByRole('button', { name: 'Clear conversation' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    act(() => {
      calls[1].onDelta('late');
      calls[1].finish();
    });

    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument());
    expect(screen.queryByText(/Earlier messages were left out/)).not.toBeInTheDocument();
    expect(screen.getByText(/Talk to the Apple Intelligence model/)).toBeInTheDocument();
  });
});
