import '@testing-library/jest-dom/vitest';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { server } from './msw/server';

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

// jsdom is missing a few browser APIs the app uses.
if (!('createObjectURL' in URL)) {
  Object.defineProperty(URL, 'createObjectURL', {
    writable: true,
    value: () => 'blob:mock-url',
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    writable: true,
    value: () => {},
  });
}

if (!navigator.clipboard) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async () => {} },
  });
}

// Node 26's fetch (undici) rejects jsdom's AbortSignal ("Expected signal to be
// an instance of AbortSignal"), so every request the app cancels — streaming
// chat, the live-camera frame loop — threw before reaching MSW. Real browsers
// accept their own signal; this test-only shim drops the signal and emulates
// the abort — both before the response (the fetch rejects) and after it (the
// body reader errors, as a browser's does mid-stream). Installed after
// server.listen(), outside MSW's interceptor, which is what throws.
const abortError = () => new DOMException('The operation was aborted.', 'AbortError');

/** The response, with a body that errors with AbortError once `signal` aborts. */
function abortableResponse(response: Response, signal: AbortSignal): Response {
  if (!response.body) return response;
  const reader = response.body.getReader();
  let finished = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const onAbort = () => {
        if (finished) return;
        finished = true;
        controller.error(abortError());
        reader.cancel().catch(() => {});
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (finished) return;
        if (done) {
          finished = true;
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        if (finished) return;
        finished = true;
        controller.error(error);
      }
    },
    cancel(reason) {
      finished = true;
      return reader.cancel(reason);
    },
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

beforeAll(() => {
  const outer = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const signal = init?.signal;
    if (!signal) return outer(input, init);
    const { signal: _dropped, ...rest } = init;
    return new Promise<Response>((resolve, reject) => {
      const abort = () => reject(abortError());
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
      outer(input, rest).then((response) => {
        signal.removeEventListener('abort', abort);
        resolve(abortableResponse(response, signal));
      }, reject);
    });
  }) as typeof fetch;
});
