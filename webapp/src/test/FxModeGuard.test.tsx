import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import { ConnectionProvider } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';

async function openPanel(name: RegExp) {
  render(
    <ConnectionProvider>
      <App />
    </ConnectionProvider>,
  );
  await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
  await userEvent.click(screen.getByRole('button', { name }));
}

// A saved mode of the right type but not one of the panel's tabs left the
// panel blank: no tab body matched.
describe('a saved effect mode the panel does not have', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('Face Changer falls back to Transform', async () => {
    localStorage.setItem('sidecar.facefx.mode', JSON.stringify('respeak'));
    await openPanel(/Face Changer/);
    expect(await screen.findByTestId('image-input')).toBeInTheDocument();
  });

  it('Voice Changer falls back to Transform', async () => {
    localStorage.setItem('sidecar.voicefx.mode', JSON.stringify('bogus'));
    await openPanel(/Voice Changer/);
    expect(await screen.findByTestId('audio-input')).toBeInTheDocument();
  });
});
