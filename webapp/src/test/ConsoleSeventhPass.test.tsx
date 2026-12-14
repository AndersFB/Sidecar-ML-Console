import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { micErrorMessage } from '../components/AudioInput';
import { copyUrl } from '../panels/ApiDocsPanel';
import { ImageGenPanel } from '../panels/ImageGenPanel';
import { ConnectionProvider } from '../state/ConnectionContext';
import { placedJoints } from '../utils/overlay';
import { BASE } from './msw/handlers';
import { server } from './msw/server';

describe('console seventh pass', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('copies the live streams as ws:// URLs', () => {
    expect(copyUrl('http://phone:8080', { path: '/v1/voice/stream' })).toBe('ws://phone:8080/v1/voice/stream');
    expect(copyUrl('https://phone', { path: '/v1/face/stream' })).toBe('wss://phone/v1/face/stream');
    expect(copyUrl('http://phone:8080', { path: '/v1/vision/ocr' })).toBe('http://phone:8080/v1/vision/ocr');
  });

  it('gives the localhost hint only outside a secure context', () => {
    const denied = new DOMException('Permission denied', 'NotAllowedError');
    expect(micErrorMessage(denied, true)).toBe('Microphone unavailable: Permission denied');
    expect(micErrorMessage(denied, false)).toContain('http://localhost');
  });

  it('drops hand joints Vision could not place', () => {
    const joints = { a: { x: 1, y: 1, confidence: 0.9 }, b: { x: 0, y: 0, confidence: 0 } };
    expect(placedJoints(joints)).toEqual([joints.a]);
  });

  it("doesn't send a saved style when the style list didn't load", async () => {
    localStorage.setItem('sidecar.imagegen.style', JSON.stringify('sketch'));
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.get(`${BASE}/v1/images/styles`, () =>
        HttpResponse.json({ error: { code: 'internal_error', message: 'x' } }, { status: 500 })),
      http.post(`${BASE}/v1/images/generations`, async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ data: [] });
      }),
    );
    render(
      <ConnectionProvider>
        <ImageGenPanel />
      </ConnectionProvider>,
    );
    const prompt = await screen.findByRole('textbox');
    await userEvent.type(prompt, 'a cat');
    await userEvent.click(screen.getByRole('button', { name: /generate/i }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].style).toBeUndefined();
  });
});
