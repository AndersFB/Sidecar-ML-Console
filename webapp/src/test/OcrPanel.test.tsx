import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import { ConnectionProvider } from '../state/ConnectionContext';
import { http, HttpResponse } from 'msw';
import { BASE, ocrFixture } from './msw/handlers';
import { server } from './msw/server';

describe('OcrPanel', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('uploads an image and shows extracted text', async () => {
    render(
      <ConnectionProvider>
        <App />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: /OCR/ }));

    const file = new File(['fake-png-bytes'], 'photo.png', { type: 'image/png' });
    const input = screen.getByTestId('image-input');
    await userEvent.upload(input, file);

    await userEvent.click(screen.getByRole('button', { name: 'Read text' }));

    const text = await screen.findByTestId('ocr-text');
    expect(text).toHaveTextContent('HELLO SIDECAR');
    expect(screen.getByText(/Detected 1 line/)).toBeInTheDocument();
  });

  it('keeps input and result across panel switches until Clear is pressed', async () => {
    render(
      <ConnectionProvider>
        <App />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: /OCR/ }));

    const file = new File(['fake-png-bytes'], 'photo.png', { type: 'image/png' });
    await userEvent.upload(screen.getByTestId('image-input'), file);
    await userEvent.click(screen.getByRole('button', { name: 'Read text' }));
    await screen.findByTestId('ocr-text');

    // Switch away: the panel stays mounted but hidden.
    await userEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.getByTestId('ocr-text')).not.toBeVisible();

    // Switch back: input preview and result are still there.
    await userEvent.click(screen.getByRole('button', { name: /OCR/ }));
    expect(screen.getByTestId('ocr-text')).toBeVisible();
    expect(screen.getByAltText('Selected input')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByTestId('ocr-text')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Yes, clear' }));
    expect(screen.queryByTestId('ocr-text')).not.toBeInTheDocument();
    expect(screen.queryByAltText('Selected input')).not.toBeInTheDocument();
    expect(screen.getByText(/Drop an image or click to browse/)).toBeInTheDocument();
  });

  it("doesn't show an earlier photo's text after a new photo is picked", async () => {
    // Before, photo A's answer landed on photo B when it arrived late.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    server.use(
      http.post(`${BASE}/v1/vision/ocr`, async () => {
        await gate;
        return HttpResponse.json(ocrFixture);
      }),
    );
    render(
      <ConnectionProvider>
        <App />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: /OCR/ }));

    await userEvent.upload(screen.getByTestId('image-input'), new File(['a'], 'a.png', { type: 'image/png' }));
    await userEvent.click(screen.getByRole('button', { name: 'Read text' }));
    await userEvent.upload(screen.getByTestId('image-input'), new File(['b'], 'b.png', { type: 'image/png' }));
    release();

    await waitFor(() => expect(screen.getByRole('button', { name: 'Read text' })).toBeEnabled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId('ocr-text')).not.toBeInTheDocument();
  });
});
