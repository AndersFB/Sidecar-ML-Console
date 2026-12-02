import { describe, expect, it } from 'vitest';
import { BASE } from './msw/handlers';

describe('fetch abort in tests (setup.ts shim)', () => {
  it('rejects with AbortError when the request is aborted', async () => {
    // Guards the shim itself, so it can't hide an app that stopped aborting.
    const controller = new AbortController();
    const pending = fetch(`${BASE}/v1/capabilities`, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects at once for a signal that is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(fetch(`${BASE}/v1/capabilities`, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
