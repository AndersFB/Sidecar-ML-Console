import { describe, expect, it } from 'vitest';
import { HttpResponse, http } from 'msw';
import { BASE } from './msw/handlers';
import { server } from './msw/server';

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

  it('errors the body reader with AbortError when aborted after the headers', async () => {
    // Without this, Stop mid-stream could not be tested: the reader would
    // wait forever on a stream the app had already cancelled.
    const encoder = new TextEncoder();
    server.use(
      http.post(`${BASE}/v1/chat/completions`, () =>
        new HttpResponse(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: first\n\n'));
              // Never closes.
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
      ),
    );
    const controller = new AbortController();
    const response = await fetch(`${BASE}/v1/chat/completions`, { method: 'POST', signal: controller.signal });
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    const next = reader.read();
    controller.abort();
    await expect(next).rejects.toMatchObject({ name: 'AbortError' });
  });
});
