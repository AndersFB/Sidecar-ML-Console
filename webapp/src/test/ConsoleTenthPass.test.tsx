import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HttpResponse, http } from 'msw';
import { ModeTabs, nextTabIndex } from '../components/EffectControls';
import { ConnectionPanel } from '../components/ConnectionPanel';
import { ConnectionProvider } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';
import { server } from './msw/server';

describe('ModeTabs keyboard', () => {
  it('maps arrows, Home and End, wrapping', () => {
    expect(nextTabIndex('ArrowRight', 2, 3)).toBe(0);
    expect(nextTabIndex('ArrowLeft', 0, 3)).toBe(2);
    expect(nextTabIndex('Home', 2, 3)).toBe(0);
    expect(nextTabIndex('End', 0, 3)).toBe(2);
    expect(nextTabIndex('a', 0, 3)).toBeNull();
    expect(nextTabIndex('ArrowDown', 0, 3)).toBeNull(); // page scroll stays
  });

  it('is one tab stop and moves selection and focus with the arrows', async () => {
    const modes = [
      { id: 'a', label: 'Alpha' },
      { id: 'b', label: 'Beta' },
      { id: 'c', label: 'Gamma' },
    ];
    const onSelect = vi.fn();
    render(<ModeTabs modes={modes} active="a" onSelect={onSelect} />);
    const tabs = screen.getAllByRole('tab');
    // Before, every mode was its own tab stop and arrows did nothing.
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    tabs[0].focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(onSelect).toHaveBeenLastCalledWith('b');
    expect(document.activeElement).toBe(tabs[1]);
    await userEvent.keyboard('{End}');
    expect(onSelect).toHaveBeenLastCalledWith('c');
  });
});

describe('ConnectionPanel failed connect', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('announces the error to screen readers', async () => {
    server.use(http.get(`${BASE}/health`, () => HttpResponse.error()));
    render(
      <ConnectionProvider>
        <ConnectionPanel />
      </ConnectionProvider>,
    );
    // Before, a plain <p> that a screen reader never announced.
    expect(await screen.findByRole('alert')).toHaveTextContent(/is the Sidecar ML app open/);
  });
});

describe('reduced motion', () => {
  it('stills animations when the system asks for less motion', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration/);
  });
});
