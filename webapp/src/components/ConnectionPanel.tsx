import { useState, type FormEvent } from 'react';
import { useConnection } from '../state/ConnectionContext';
import { inputClass } from './Primitives';

const STATUS_STYLE: Record<string, { dot: string; text: string; label: string }> = {
  idle: { dot: 'bg-ink-3', text: 'text-ink-3', label: 'Not connected' },
  connecting: { dot: 'bg-amber-a animate-pulse', text: 'text-amber-a', label: 'Connecting…' },
  online: { dot: 'bg-mint', text: 'text-mint', label: 'Online' },
  offline: { dot: 'bg-coral', text: 'text-coral', label: 'Offline' },
};

export function ConnectionPanel() {
  const {
    baseUrl,
    token,
    status,
    health,
    error,
    errorKind,
    recentUrls,
    setBaseUrl,
    setToken,
    rememberToken,
    setRememberToken,
    connect,
  } = useConnection();
  const [showToken, setShowToken] = useState(false);
  // The token is a secret: masked by default, revealed only on request.
  const [revealToken, setRevealToken] = useState(false);
  const style = STATUS_STYLE[status];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void connect();
  };

  return (
    <form onSubmit={submit} className="card flex flex-col gap-2 p-3">
      <div className="flex items-center justify-between">
        <span className={`flex items-center gap-2 text-xs font-medium ${style.text}`}>
          <span className={`size-2 rounded-full ${style.dot}`} />
          {style.label}
          {health && status === 'online' && (
            <span className="text-ink-3">· {health.app} {health.version}</span>
          )}
        </span>
        <button
          type="button"
          onClick={() => {
            // Hiding the field also re-masks it, so it never reopens revealed.
            if (showToken) setRevealToken(false);
            setShowToken((value) => !value);
          }}
          aria-expanded={showToken}
          className="text-xs text-ink-3 hover:text-cyan-a"
        >
          {showToken ? 'hide token' : 'token'}
        </button>
      </div>

      {/* Full-width row so the whole address is readable; history via datalist. */}
      <input
        className={`${inputClass} w-full font-mono text-xs`}
        value={baseUrl}
        onChange={(event) => setBaseUrl(event.target.value)}
        placeholder="http://192.168.1.20:8080"
        aria-label="Server address"
        list="sidecar-url-history"
      />
      <datalist id="sidecar-url-history">
        {recentUrls.map((url) => (
          <option key={url} value={url} />
        ))}
      </datalist>

      {showToken && (
        <div className="flex items-center gap-2">
          <input
            type={revealToken ? 'text' : 'password'}
            className={`${inputClass} min-w-0 flex-1 font-mono text-xs`}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="Bearer token (only if auth is enabled on the phone)"
            aria-label="Bearer token"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          <button
            type="button"
            onClick={() => setRevealToken((value) => !value)}
            // Toggle button: a constant name, with the state in aria-pressed.
            aria-pressed={revealToken}
            aria-label="Show token"
            className={`shrink-0 text-xs hover:text-cyan-a ${revealToken ? 'text-cyan-a' : 'text-ink-3'}`}
          >
            show
          </button>
        </div>
      )}
      {showToken && (
        <label className="flex items-center gap-2 text-xs text-ink-3">
          <input
            type="checkbox"
            checked={rememberToken}
            onChange={(event) => setRememberToken(event.target.checked)}
            aria-describedby="remember-token-hint"
          />
          Remember token
          <span id="remember-token-hint" className="text-ink-3/70">
            (otherwise forgotten when this tab closes)
          </span>
        </label>
      )}

      <button type="submit" className="btn-gradient w-full px-3 py-1.5 text-xs">
        Connect
      </button>

      {status === 'offline' && error && (
        <p role="alert" className="text-xs text-coral">
          {error}
          {errorKind === 'network' && ' — is the Sidecar ML app open with the server running?'}
          {errorKind === 'unauthorized' &&
            " — auth is on: click “token” and paste the bearer token from the phone's Settings tab."}
        </p>
      )}
    </form>
  );
}
