import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import App from '../App';
import { ConnectionProvider } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';
import { server } from './msw/server';
import { HighlightedText } from '../panels/NlpPanel';

describe('NlpPanel highlighting', () => {
  it('highlights entities by the UTF-16 offsets the phone sends', () => {
    // "👍" is two UTF-16 units and the flag four, so "Paris" starts at 16
    // and "Rome" at 31 — the offsets the phone answers with.
    const text = '👍 Anna visited Paris 🇩🇰 and Rome';
    render(
      <HighlightedText
        text={text}
        result={{
          entities: [
            { text: 'Paris', type: 'place', start: 16, end: 21 },
            { text: 'Rome', type: 'place', start: 31, end: 35 },
          ],
        }}
      />,
    );
    const marks = screen.getAllByTitle('place').map((mark) => mark.textContent);
    expect(marks).toEqual(['Paris', 'Rome']);
  });
});

describe('NlpPanel after an edit', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('keeps highlighting the text that was analyzed', async () => {
    // Before, the marks were cut from whatever the box held after an edit,
    // so they covered the wrong characters.
    server.use(
      http.post(`${BASE}/v1/nlp/analyze`, () =>
        HttpResponse.json({ entities: [{ text: 'Paris', type: 'place', start: 10, end: 15 }] }),
      ),
    );
    render(
      <ConnectionProvider>
        <App />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: /Text Analysis/ }));

    const box = screen.getByLabelText('Text to analyze');
    await userEvent.clear(box); // the panel starts with a sample sentence
    await userEvent.type(box, 'I visited Paris');
    await userEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    expect(await screen.findByTitle('place')).toHaveTextContent('Paris');

    await userEvent.type(box, '{Home}Last year ');
    expect(screen.getByTitle('place')).toHaveTextContent('Paris');
  });
});
