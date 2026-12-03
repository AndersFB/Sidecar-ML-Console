import { beforeEach, describe, expect, it } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { ConnectionProvider, useConnection } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';

let connection!: ReturnType<typeof useConnection>;
function Probe() {
  connection = useConnection();
  return null;
}

describe('connectedConfig', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('keeps its identity when a reconnect reaches the same phone with the same token', async () => {
    // A new object invalidated in-flight panel results and restarted live views.
    render(
      <ConnectionProvider>
        <Probe />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(connection.status).toBe('online'));
    const first = connection.connectedConfig;
    expect(first).toEqual({ baseUrl: BASE, token: undefined });

    // Typed without the scheme: a different `config` object, the same phone.
    act(() => connection.setBaseUrl(BASE.replace('http://', '')));
    await act(() => connection.connect());
    expect(connection.status).toBe('online');
    expect(connection.connectedConfig).toBe(first);

    // A different token is a new snapshot.
    act(() => connection.setToken('secret'));
    await act(() => connection.connect());
    expect(connection.connectedConfig).not.toBe(first);
    expect(connection.connectedConfig).toEqual({ baseUrl: BASE, token: 'secret' });
  });
});
