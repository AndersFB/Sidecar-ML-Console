import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConnectionPanel } from '../components/ConnectionPanel';
import { ConnectionProvider } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';

function renderPanel() {
  return render(
    <ConnectionProvider>
      <ConnectionPanel />
    </ConnectionProvider>,
  );
}

describe('ConnectionPanel token field', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
    localStorage.setItem('sidecar.token', 'secret-token');
  });

  async function openTokenField() {
    renderPanel();
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'token' }));
    return screen.getByLabelText('Bearer token');
  }

  it('is a masked password field by default', async () => {
    const input = await openTokenField();
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).toHaveValue('secret-token');
    expect(screen.getByRole('button', { name: 'Show token' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('reveals and re-masks the token, keeping the value', async () => {
    const input = await openTokenField();
    const toggle = screen.getByRole('button', { name: 'Show token' });

    await userEvent.click(toggle);
    expect(input).toHaveAttribute('type', 'text');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(input).toHaveValue('secret-token');

    // Keyboard operable: focus the toggle and press Enter / Space.
    toggle.focus();
    await userEvent.keyboard('{Enter}');
    expect(input).toHaveAttribute('type', 'password');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await userEvent.keyboard(' ');
    expect(input).toHaveAttribute('type', 'text');

    await userEvent.type(input, '-2');
    expect(input).toHaveValue('secret-token-2');
    expect(localStorage.getItem('sidecar.token')).toBe('secret-token-2');
  });
});
