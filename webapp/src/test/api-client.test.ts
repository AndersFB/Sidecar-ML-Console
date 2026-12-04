import { describe, expect, it } from 'vitest';
import { HttpResponse, http } from 'msw';
import { ApiError, api, joinUrl } from '../api/client';
import { BASE } from './msw/handlers';
import { server } from './msw/server';

describe('joinUrl', () => {
  it('joins base and path cleanly', () => {
    expect(joinUrl('http://x:8080', '/health')).toBe('http://x:8080/health');
    expect(joinUrl('http://x:8080/', '/health')).toBe('http://x:8080/health');
    expect(joinUrl('http://x:8080//', 'health')).toBe('http://x:8080/health');
  });
});

describe('api client', () => {
  it('fetches health', async () => {
    const health = await api.health({ baseUrl: BASE });
    expect(health.app).toBe('Sidecar ML');
    expect(health.uptime_s).toBeCloseTo(12.5);
  });

  it('sends the bearer token when configured', async () => {
    let received: string | null = null;
    server.use(
      http.get(`${BASE}/health`, ({ request }) => {
        received = request.headers.get('Authorization');
        return HttpResponse.json({ status: 'ok', app: 'x', version: '1', uptime_s: 0 });
      }),
    );
    await api.health({ baseUrl: BASE, token: 'secret-token' });
    expect(received).toBe('Bearer secret-token');
  });

  it('maps the error envelope to ApiError', async () => {
    server.use(
      http.post(`${BASE}/v1/vision/ocr`, () =>
        HttpResponse.json(
          {
            error: {
              code: 'capability_unavailable',
              message: 'Not on this device.',
              type: 'service_unavailable_error',
            },
          },
          { status: 503 },
        ),
      ),
    );
    const attempt = api.ocr({ baseUrl: BASE }, new Blob(['x'], { type: 'image/png' }));
    await expect(attempt).rejects.toThrowError(ApiError);
    await expect(
      api.ocr({ baseUrl: BASE }, new Blob(['x'], { type: 'image/png' })),
    ).rejects.toMatchObject({
      status: 503,
      code: 'capability_unavailable',
      message: 'Not on this device.',
    });
  });

  it('posts binary bodies with the blob content type', async () => {
    let contentType: string | null = null;
    server.use(
      http.post(`${BASE}/v1/vision/ocr`, ({ request }) => {
        contentType = request.headers.get('Content-Type');
        return HttpResponse.json({ image: { width: 1, height: 1 }, text: '', lines: [] });
      }),
    );
    await api.ocr({ baseUrl: BASE }, new Blob(['png-bytes'], { type: 'image/png' }));
    expect(contentType).toBe('image/png');
  });
});

describe('normalizeBaseUrl', () => {
  it('trims the address and adds http:// when no scheme is typed', async () => {
    // "192.168.1.5:8080" was fetched as a path on the console's own origin,
    // and new URL() on it blanked the app in the broadcast views.
    const { normalizeBaseUrl } = await import('../state/ConnectionContext');
    expect(normalizeBaseUrl(' 192.168.1.5:8080 ')).toBe('http://192.168.1.5:8080');
    expect(normalizeBaseUrl('http://10.0.0.2:8080')).toBe('http://10.0.0.2:8080');
    expect(normalizeBaseUrl('https://phone.local')).toBe('https://phone.local');
    expect(normalizeBaseUrl('')).toBe('');
  });

  it('drops a trailing /v1 and trailing slashes pasted from the chat card', async () => {
    // The chat card shows `{address}/v1` for OpenAI SDKs; the console adds
    // `/v1/...` itself, so keeping it would request `/v1/v1/health`.
    const { normalizeBaseUrl } = await import('../state/ConnectionContext');
    expect(normalizeBaseUrl('http://192.168.1.5:8080/v1')).toBe('http://192.168.1.5:8080');
    expect(normalizeBaseUrl('http://192.168.1.5:8080/v1/')).toBe('http://192.168.1.5:8080');
    expect(normalizeBaseUrl('192.168.1.5:8080/V1 ')).toBe('http://192.168.1.5:8080');
    expect(normalizeBaseUrl('http://192.168.1.5:8080/')).toBe('http://192.168.1.5:8080');
    expect(normalizeBaseUrl('http://phone.local//')).toBe('http://phone.local');
    // Only a whole trailing segment, and a bare scheme stays as typed.
    expect(normalizeBaseUrl('http://phone.local/v10')).toBe('http://phone.local/v10');
    expect(normalizeBaseUrl('http://')).toBe('http://');
  });
});
