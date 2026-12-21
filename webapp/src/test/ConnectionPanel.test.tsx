import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { ConnectionPanel } from '../components/ConnectionPanel';
import { CONNECT_TIMEOUT_MS, ConnectionProvider, useConnection } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';
import { server } from './msw/server';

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
    sessionStorage.clear();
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

describe('ConnectionPanel token handling', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('hiding the field re-masks the token', async () => {
    localStorage.setItem('sidecar.token', 'secret-token');
    renderPanel();
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'token' }));
    await userEvent.click(screen.getByRole('button', { name: 'Show token' }));
    expect(screen.getByLabelText('Bearer token')).toHaveAttribute('type', 'text');

    await userEvent.click(screen.getByRole('button', { name: 'hide token' }));
    await userEvent.click(screen.getByRole('button', { name: 'token' }));
    expect(screen.getByLabelText('Bearer token')).toHaveAttribute('type', 'password');
  });

  it('trims a pasted token before saving and sending it', async () => {
    const seen: (string | null)[] = [];
    server.use(
      http.get(`${BASE}/health`, ({ request }) => {
        seen.push(request.headers.get('Authorization'));
        return HttpResponse.json({ status: 'ok', app: 'Sidecar ML', version: '1', uptime_s: 1 });
      }),
    );
    renderPanel();
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'token' }));
    await userEvent.click(screen.getByLabelText('Bearer token'));
    await userEvent.paste('abc123 ');
    // A new token is kept for this tab only (no "Remember token").
    expect(sessionStorage.getItem('sidecar.token')).toBe('abc123');

    seen.length = 0;
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(seen).toEqual(['Bearer abc123']));
  });
});

describe('ConnectionPanel connect failures', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('a 401 shows the token hint, not the "is the app open" hint', async () => {
    server.use(
      http.get(`${BASE}/health`, () =>
        HttpResponse.json({ error: { code: 'unauthorized', message: 'Missing bearer token' } }, { status: 401 }),
      ),
    );
    renderPanel();
    expect(await screen.findByText(/Missing bearer token/)).toHaveTextContent(/paste the bearer token/);
    expect(screen.queryByText(/is the Sidecar ML app open/)).not.toBeInTheDocument();
  });

  it('a network failure shows the "is the app open" hint', async () => {
    server.use(http.get(`${BASE}/health`, () => HttpResponse.error()));
    renderPanel();
    expect(await screen.findByText(/is the Sidecar ML app open/)).toBeInTheDocument();
  });

  it('gives up after 10 s when the phone never answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    server.use(http.get(`${BASE}/health`, () => new Promise<Response>(() => {})));
    renderPanel();
    await waitFor(() => expect(screen.getByText(/Connecting/)).toBeInTheDocument());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS);
    });
    expect(await screen.findByText(/didn't answer within 10 s/)).toBeInTheDocument();
    expect(screen.getByText(/Offline/)).toBeInTheDocument();
  });

  it('a failed connect keeps the last good connection for live views and results', async () => {
    let connection!: ReturnType<typeof useConnection>;
    function Probe() {
      connection = useConnection();
      return null;
    }
    render(
      <ConnectionProvider>
        <ConnectionPanel />
        <Probe />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(connection.status).toBe('online'));
    const good = connection.connectedConfig;
    expect(good?.baseUrl).toBe(BASE);

    server.use(http.get('http://typo.test:8080/health', () => HttpResponse.error()));
    act(() => connection.setBaseUrl('http://typo.test:8080'));
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(connection.status).toBe('offline'));
    expect(connection.connectedConfig).toBe(good);
  });
});

describe('ConnectionProvider without storage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('still renders and accepts an address when localStorage throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    server.use(http.get('http://127.0.0.1:8080/health', () => HttpResponse.error()));
    renderPanel();
    const address = screen.getByLabelText('Server address');
    await userEvent.clear(address);
    await userEvent.type(address, 'phone.test:8080');
    expect(address).toHaveValue('phone.test:8080');
  });
});


describe('ConnectionPanel token storage', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  async function openTokenField() {
    renderPanel();
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'token' }));
    return screen.getByLabelText('Bearer token');
  }

  it('keeps a new token for this tab only by default', async () => {
    const input = await openTokenField();
    expect(screen.getByRole('checkbox', { name: /Remember token/ })).not.toBeChecked();
    await userEvent.type(input, 'fresh');
    expect(sessionStorage.getItem('sidecar.token')).toBe('fresh');
    expect(localStorage.getItem('sidecar.token')).toBeNull();
  });

  it('Remember token moves it to localStorage and back', async () => {
    const input = await openTokenField();
    await userEvent.type(input, 'kept');
    const remember = screen.getByRole('checkbox', { name: /Remember token/ });

    await userEvent.click(remember);
    expect(localStorage.getItem('sidecar.token')).toBe('kept');
    expect(sessionStorage.getItem('sidecar.token')).toBeNull();
    expect(localStorage.getItem('sidecar.rememberToken')).toBe('1');

    await userEvent.click(remember);
    expect(localStorage.getItem('sidecar.token')).toBeNull();
    expect(sessionStorage.getItem('sidecar.token')).toBe('kept');
    expect(localStorage.getItem('sidecar.rememberToken')).toBe('0');
  });

  it('a token saved before this option stays remembered', async () => {
    localStorage.setItem('sidecar.token', 'old');
    const input = await openTokenField();
    expect(input).toHaveValue('old');
    expect(screen.getByRole('checkbox', { name: /Remember token/ })).toBeChecked();
  });

  it('a session token is read back from sessionStorage', async () => {
    localStorage.setItem('sidecar.rememberToken', '0');
    sessionStorage.setItem('sidecar.token', 'tab-only');
    localStorage.setItem('sidecar.token', 'stale');
    const input = await openTokenField();
    expect(input).toHaveValue('tab-only');
  });
});
