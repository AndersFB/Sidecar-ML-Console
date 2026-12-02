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
// the abort. Installed after server.listen(), outside MSW's interceptor,
// which is what throws.
beforeAll(() => {
  const outer = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const signal = init?.signal;
    if (!signal) return outer(input, init);
    const { signal: _dropped, ...rest } = init;
    return new Promise<Response>((resolve, reject) => {
      const abort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
      outer(input, rest).then(resolve, reject);
    });
  }) as typeof fetch;
});
