import { Component, type ErrorInfo, type ReactNode } from 'react';
import { idbClear } from '../utils/idb';
import { log } from '../utils/log';
import { ConfirmButton } from './ConfirmButton';

/** How long Reset waits for IndexedDB before reloading anyway. */
export const IDB_CLEAR_TIMEOUT_MS = 2000;

/**
 * Clears what the console saved — the `sidecar.*` localStorage keys and its
 * IndexedDB store — so a corrupt saved value can't crash it again on reload.
 */
export async function resetSavedData(): Promise<void> {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith('sidecar.')) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch {
    // storage unavailable — nothing to clear there
  }
  try {
    // The token lives here unless "Remember token" is on.
    sessionStorage.removeItem('sidecar.token');
  } catch {
    // storage unavailable
  }
  // indexedDB.open can hang (another tab blocking it, a wedged browser
  // profile); Reset must still reload, so the clear gets a deadline.
  await Promise.race([
    idbClear(),
    new Promise<void>((resolve) => setTimeout(resolve, IDB_CLEAR_TIMEOUT_MS)),
  ]);
}

/** Last line of defence: a render error shows this instead of a blank page. */
export class ErrorBoundary extends Component<
  { children: ReactNode; onReset?: () => void },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    log.error('the console crashed:', error, info.componentStack);
  }

  private reset = async () => {
    await resetSavedData();
    if (this.props.onReset) this.props.onReset();
    else window.location.reload();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="card m-4 flex max-w-xl flex-col gap-3 p-4 text-sm">
        <p className="font-medium text-coral">Something went wrong in the console.</p>
        <p className="text-ink-2">
          Reloading usually fixes it. If it keeps happening, saved settings or results may be
          damaged: resetting clears them (the phone is not affected).
        </p>
        <p className="font-mono text-xs text-ink-3">{error.message}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-gradient px-4 py-2 text-sm"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
          <ConfirmButton
            variant="danger"
            question="Delete all saved settings and results?"
            confirmLabel="Yes, reset"
            onConfirm={() => void this.reset()}
          >
            Reset saved data
          </ConfirmButton>
        </div>
      </div>
    );
  }
}
