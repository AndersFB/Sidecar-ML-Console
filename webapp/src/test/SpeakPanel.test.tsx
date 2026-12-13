import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { SpeakPanel } from '../panels/SpeakPanel';
import { ConnectionProvider } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';
import { server } from './msw/server';

type SpeakBody = { text: string; voice?: string; rate?: number };

function phone(voices: Response | (() => Response)) {
  const sent: SpeakBody[] = [];
  server.use(
    http.get(`${BASE}/v1/speech/voices`, typeof voices === 'function' ? voices : () => voices),
    http.post(`${BASE}/v1/speech/speak`, async ({ request }) => {
      sent.push((await request.json()) as SpeakBody);
      return HttpResponse.json({ content_type: 'audio/wav', data_base64: 'UklGRg==', duration_s: 0.1 });
    }),
  );
  return sent;
}

describe('SpeakPanel', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it("doesn't send a saved voice the menu isn't showing", async () => {
    // The voice list failed to load, so the menu says "Default voice": the
    // saved id was still sent, and a voice no longer on the phone is a 400.
    localStorage.setItem('sidecar.speak.voice', JSON.stringify('com.apple.voice.gone'));
    const sent = phone(() => HttpResponse.json({ error: { code: 'internal_error', message: 'x' } }, { status: 500 }));
    render(
      <ConnectionProvider>
        <SpeakPanel />
      </ConnectionProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Synthesize' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].voice).toBeUndefined();
  });

  it('sends a listed voice', async () => {
    localStorage.setItem('sidecar.speak.voice', JSON.stringify('com.apple.voice.a'));
    const sent = phone(
      HttpResponse.json({
        voices: [{ identifier: 'com.apple.voice.a', name: 'A', language: 'en-US', quality: 'default', is_personal: false }],
      }),
    );
    render(
      <ConnectionProvider>
        <SpeakPanel />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText('Voice')).toHaveValue('com.apple.voice.a'));
    await userEvent.click(screen.getByRole('button', { name: 'Synthesize' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].voice).toBe('com.apple.voice.a');
  });
});
