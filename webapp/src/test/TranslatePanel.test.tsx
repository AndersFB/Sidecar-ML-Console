import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { TranslatePanel } from '../panels/TranslatePanel';
import { ConnectionProvider } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';
import { server } from './msw/server';

type TranslateBody = { texts: string[]; source?: string; target: string };

function phone(languages: string[]) {
  const sent: TranslateBody[] = [];
  server.use(
    http.get(`${BASE}/v1/translation/languages`, () => HttpResponse.json({ languages })),
    http.post(`${BASE}/v1/translation/translate`, async ({ request }) => {
      const body = (await request.json()) as TranslateBody;
      sent.push(body);
      return HttpResponse.json({ translations: [{ text: 'Hallo', source: body.source, target: body.target }] });
    }),
  );
  return sent;
}

async function renderPanel() {
  render(
    <ConnectionProvider>
      <TranslatePanel />
    </ConnectionProvider>,
  );
  await userEvent.type(screen.getByLabelText('Text to translate'), 'Hello');
}

describe('TranslatePanel', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('replaces a saved source the phone does not offer with Auto-detect', async () => {
    localStorage.setItem('sidecar.translate.source', JSON.stringify('xx'));
    localStorage.setItem('sidecar.translate.target', JSON.stringify('de'));
    const sent = phone(['de', 'en', 'fr']);
    await renderPanel();

    await waitFor(() => expect(screen.getByLabelText('Source language')).toHaveValue(''));
    expect(screen.getByLabelText('Target language')).toHaveValue('de');
    await userEvent.click(screen.getByRole('button', { name: 'Translate' }));

    expect(await screen.findByText('Translation (de)')).toBeInTheDocument();
    expect(sent[0]).not.toHaveProperty('source');
    expect(sent[0].target).toBe('de');
  });

  it('replaces a saved target the phone does not offer with one that differs from the source', async () => {
    localStorage.setItem('sidecar.translate.source', JSON.stringify('en'));
    localStorage.setItem('sidecar.translate.target', JSON.stringify('da'));
    const sent = phone(['en', 'fr']);
    await renderPanel();

    await waitFor(() => expect(screen.getByLabelText('Target language')).toHaveValue('fr'));
    expect(screen.getByLabelText('Source language')).toHaveValue('en');
    expect(screen.getByRole('button', { name: 'Translate' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Translate' }));

    expect(await screen.findByText('Translation (fr)')).toBeInTheDocument();
    expect(sent[0]).toMatchObject({ source: 'en', target: 'fr' });
  });

  it('Auto-detect sends no source, so the phone detects it', async () => {
    const sent = phone(['de', 'en']);
    await renderPanel();
    await waitFor(() => expect(screen.getByRole('option', { name: 'Auto-detect' })).toBeInTheDocument());
    await userEvent.selectOptions(screen.getByLabelText('Source language'), '');
    await userEvent.click(screen.getByRole('button', { name: 'Translate' }));

    expect(await screen.findByText('Hallo')).toBeInTheDocument();
    expect(sent[0]).not.toHaveProperty('source');
    expect(sent[0].target).toBe('de');
  });

  it('disables Translate with a hint when source and target are the same', async () => {
    phone(['de', 'en']);
    await renderPanel();
    await userEvent.selectOptions(screen.getByLabelText('Target language'), 'en');

    expect(screen.getByRole('button', { name: 'Translate' })).toBeDisabled();
    expect(screen.getByText('Pick two different languages to translate.')).toBeInTheDocument();
  });

  it('renders the translation with dir="auto" for right-to-left languages', async () => {
    phone(['de', 'en']);
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Translate' }));
    expect(await screen.findByText('Hallo')).toHaveAttribute('dir', 'auto');
  });
});
