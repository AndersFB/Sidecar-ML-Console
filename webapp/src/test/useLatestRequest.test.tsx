import { beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useConnection } from '../state/ConnectionContext';
import type { ReactNode } from 'react';
import { ConnectionProvider } from '../state/ConnectionContext';
import { useLatestRequest } from '../utils/useLatestRequest';
import { BASE } from './msw/handlers';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const wrapper = ({ children }: { children: ReactNode }) => <ConnectionProvider>{children}</ConnectionProvider>;

/** Renders the hook and waits for the provider's auto-connect, which would
 * otherwise drop a request started before it lands. */
async function renderConnected() {
  const rendered = renderHook(() => ({ request: useLatestRequest(), connection: useConnection() }), { wrapper });
  await waitFor(() => expect(rendered.result.current.connection.status).toBe('online'));
  return {
    ...rendered,
    result: {
      get current() {
        return rendered.result.current.request;
      },
    },
  };
}

describe('useLatestRequest', () => {
  beforeEach(() => {
    // The provider connects on mount; point it at the test phone.
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('drops a result that arrives after a newer request started', async () => {
    // Photo A's answer must never land on photo B.
    const { result } = await renderConnected();
    const shown: string[] = [];
    const first = deferred<string>();

    let a!: Promise<void>;
    act(() => {
      a = result.current.run(() => first.promise, (v) => shown.push(v), () => {});
    });
    await act(() => result.current.run(async () => 'B', (v) => shown.push(v), () => {}));
    await act(async () => {
      first.resolve('A');
      await a;
    });

    expect(shown).toEqual(['B']);
    expect(result.current.busy).toBe(false);
  });

  it('drops the result and the error after invalidate (the input changed)', async () => {
    const { result } = await renderConnected();
    const shown: string[] = [];
    const errors: unknown[] = [];
    const ok = deferred<string>();
    const bad = deferred<string>();

    let p1!: Promise<void>;
    act(() => {
      p1 = result.current.run(() => ok.promise, (v) => shown.push(v), (e) => errors.push(e));
    });
    expect(result.current.busy).toBe(true);
    act(() => result.current.invalidate());
    expect(result.current.busy).toBe(false);
    await act(async () => {
      ok.resolve('late');
      await p1;
    });

    let p2!: Promise<void>;
    act(() => {
      p2 = result.current.run(() => bad.promise, (v) => shown.push(v), (e) => errors.push(e));
    });
    act(() => result.current.invalidate());
    await act(async () => {
      bad.reject(new Error('late failure'));
      await p2;
    });

    expect(shown).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('applies the current request and clears busy', async () => {
    const { result } = await renderConnected();
    const shown: string[] = [];
    const errors: string[] = [];
    await act(() => result.current.run(async () => 'done', (v) => shown.push(v), () => {}));
    await act(() =>
      result.current.run(
        async () => {
          throw new Error('nope');
        },
        () => {},
        (e) => errors.push((e as Error).message),
      ),
    );
    expect(shown).toEqual(['done']);
    expect(errors).toEqual(['nope']);
    expect(result.current.busy).toBe(false);
  });

  it('drops the result when the panel goes away', async () => {
    const { result, unmount } = await renderConnected();
    const shown: string[] = [];
    const slow = deferred<string>();
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.run(() => slow.promise, (v) => shown.push(v), () => {});
    });
    unmount();
    slow.resolve('late');
    await pending;
    expect(shown).toEqual([]);
  });
});
