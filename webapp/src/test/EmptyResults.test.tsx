import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { HighlightedText } from '../panels/NlpPanel';
import { ShazamPanel } from '../panels/ShazamPanel';
import { SoundPanel } from '../panels/SoundPanel';
import { ConnectionProvider, useConnection } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';
import { server } from './msw/server';

let connection!: ReturnType<typeof useConnection>;
function Probe() {
  connection = useConnection();
  return null;
}

async function renderWithClip(panel: React.ReactNode) {
  render(
    <ConnectionProvider>
      <Probe />
      {panel}
    </ConnectionProvider>,
  );
  await waitFor(() => expect(connection.status).toBe('online'));
  await userEvent.upload(
    screen.getByTestId('audio-input'),
    new File(['RIFF'], 'clip.wav', { type: 'audio/wav' }),
  );
}

describe('empty results say so instead of showing nothing', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('NLP: no entities', () => {
    render(<HighlightedText text={'one\ntwo'} result={{ entities: [] }} />);
    expect(screen.getByText('No entities found.')).toBeInTheDocument();
    const paragraph = screen.getByText(/one/);
    expect(paragraph).toHaveAttribute('dir', 'auto');
    expect(paragraph).toHaveClass('whitespace-pre-wrap');
  });

  it('NLP: highlighted text keeps line breaks and its direction', () => {
    render(
      <HighlightedText
        text={'line one\nParis'}
        result={{ entities: [{ text: 'Paris', type: 'place', start: 9, end: 14 }] }}
      />,
    );
    const paragraph = screen.getByTitle('place').parentElement!;
    expect(paragraph).toHaveAttribute('dir', 'auto');
    expect(paragraph).toHaveClass('whitespace-pre-wrap');
    expect(screen.queryByText('No entities found.')).not.toBeInTheDocument();
  });

  it('Sound: an empty top list', async () => {
    server.use(
      http.post(`${BASE}/v1/sound/classify`, () =>
        HttpResponse.json({ duration_s: 1.5, windows: [], top: [] }),
      ),
    );
    await renderWithClip(<SoundPanel />);
    await userEvent.click(screen.getByRole('button', { name: 'Detect sounds' }));
    expect(await screen.findByText('No sounds recognised.')).toBeInTheDocument();
  });

  it('Shazam: matched with no song details', async () => {
    server.use(http.post(`${BASE}/v1/shazam/match`, () => HttpResponse.json({ matched: true })));
    await renderWithClip(<ShazamPanel />);
    await userEvent.click(screen.getByRole('button', { name: 'Identify song' }));
    expect(
      await screen.findByText('Matched, but the phone sent no song details.'),
    ).toBeInTheDocument();
  });
});
