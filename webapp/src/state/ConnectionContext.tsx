import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api, joinUrl, ApiError, type ApiConfig } from '../api/client';
import type { Capability, Health } from '../api/types';
import { log } from '../utils/log';
import { usePersistentState } from '../utils/usePersistentState';

export type ConnectionStatus = 'idle' | 'connecting' | 'online' | 'offline';

/** Why the last connect failed: no answer at all, a missing/wrong token, or another error. */
export type ConnectionErrorKind = 'network' | 'unauthorized' | 'other';

/** How long connect waits for the phone before giving up. */
export const CONNECT_TIMEOUT_MS = 10_000;

interface ConnectionState {
  baseUrl: string;
  token: string;
  status: ConnectionStatus;
  health: Health | null;
  capabilities: Capability[];
  error: string | null;
  errorKind: ConnectionErrorKind | null;
  config: ApiConfig;
  /**
   * Config snapshot from the last successful connect; null until the first
   * one. A failed connect keeps it (a typo in the address must not move live
   * views to the typo or drop in-flight results). Use this (not `config`,
   * which tracks the address field live) for fetches that should only re-run
   * after an actual reconnect.
   */
  connectedConfig: ApiConfig | null;
  /** Successfully connected addresses, most recent first. */
  recentUrls: string[];
  setBaseUrl: (url: string) => void;
  setToken: (token: string) => void;
  /** Whether the token is kept across browser restarts (localStorage) or
   *  only for this tab's session (sessionStorage, the default). */
  rememberToken: boolean;
  setRememberToken: (remember: boolean) => void;
  connect: () => Promise<void>;
}

const ConnectionContext = createContext<ConnectionState | null>(null);

const STORAGE_URL = 'sidecar.baseUrl';
const STORAGE_TOKEN = 'sidecar.token';
/** "1" keeps the token in localStorage; "0" (or unset) keeps it per session. */
export const STORAGE_REMEMBER_TOKEN = 'sidecar.rememberToken';

type Store = 'local' | 'session';

function storage(store: Store): Storage {
  return store === 'local' ? localStorage : sessionStorage;
}

// Storage can be unavailable (blocked site data, some private modes) — the
// connection must still work, just without remembering the address.
function readStorage(key: string, store: Store = 'local'): string | null {
  try {
    return storage(store).getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string, store: Store = 'local'): void {
  try {
    storage(store).setItem(key, value);
  } catch {
    // not persisted; the in-memory value still applies
  }
}

function removeStorage(key: string, store: Store): void {
  try {
    storage(store).removeItem(key);
  } catch {
    // nothing to remove
  }
}

/**
 * The token is a secret, so by default it lives only as long as the tab
 * (sessionStorage). "Remember token" keeps it in localStorage instead. A token
 * saved before this choice existed (in localStorage, no flag) counts as
 * remembered, so an update doesn't sign anyone out.
 */
export function initialRememberToken(): boolean {
  const flag = readStorage(STORAGE_REMEMBER_TOKEN);
  if (flag === '1') return true;
  if (flag === '0') return false;
  return Boolean(readStorage(STORAGE_TOKEN));
}

/** Saves the token in the chosen store and clears it from the other one. */
function saveToken(value: string, remember: boolean): void {
  const [keep, drop]: [Store, Store] = remember ? ['local', 'session'] : ['session', 'local'];
  removeStorage(STORAGE_TOKEN, drop);
  if (value) writeStorage(STORAGE_TOKEN, value, keep);
  else removeStorage(STORAGE_TOKEN, keep);
}

/** Pre-flight warnings for configurations that can never reach a phone. */
function logConnectPreflight(baseUrl: string) {
  log.info(`connecting to ${baseUrl} (console page origin: ${window.location.origin})`);
  if (window.location.protocol === 'https:' && baseUrl.startsWith('http:')) {
    log.warn(
      'Mixed content: this page is served over https:// but the phone address is http:// — browsers silently block such requests. Open the console over http:// (e.g. the npm run dev URL) or from a downloaded file instead.',
    );
  }
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(baseUrl)) {
    log.warn(
      `${baseUrl} points at THIS computer, not the phone. Enter the address shown on the phone's Connect card (something like http://192.168.1.x:8080).`,
    );
  }
}

/** Explains a failed connect attempt in the console with concrete next steps. */
function logConnectFailure(baseUrl: string, err: unknown) {
  if (err instanceof ApiError) {
    log.error(
      `the phone responded, but with an error: HTTP ${err.status} [${err.code}] ${err.message} — network path is fine.`,
    );
    if (err.status === 401) {
      log.warn(
        'Auth is enabled on the phone — click "token" above the address field and paste the bearer token from the phone\'s Settings tab.',
      );
    }
    return;
  }
  log.error('network-level failure — the request never reached the phone (or the browser blocked it):', err);
  log.warn(
    [
      'Checklist:',
      `  1. Phone and this computer on the same Wi-Fi? What you typed (${baseUrl}) must exactly match the phone's Connect card.`,
      '  2. Is the Sidecar ML app open in the FOREGROUND with the server running? iOS closes the server when the app is backgrounded or the phone locks.',
      `  3. Open ${joinUrl(baseUrl, '/health')} directly in a new browser tab. JSON there means the network is fine and the browser is blocking this page (check the address bar / site settings for a "local network" permission). No response means wrong IP, different network, or router AP-isolation.`,
      '  4. On the phone: Settings → Privacy & Security → Local Network → Sidecar ML must be ON.',
      "  5. If the phone shows an address on interface pdp_ip0 (cellular) instead of en0 (Wi-Fi), it isn't reachable from this computer — turn the phone's Wi-Fi on.",
    ].join('\n'),
  );
}

/**
 * The address as typed, made usable: trimmed, and `http://` added when no
 * scheme is given. "192.168.1.5:8080" used to be fetched as a path relative
 * to the console page ("not valid JSON"), and `new URL()` on it in the
 * broadcast views threw during render and blanked the whole app.
 *
 * A trailing `/v1` (and any trailing slash) is dropped too: the phone's chat
 * card tells OpenAI SDK users to use `{address}/v1`, so people paste that
 * back here, and every console path already starts with `/v1`.
 */
export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const [, scheme, rest] = /^([a-z][a-z0-9+.-]*:\/\/)(.*)$/is.exec(withScheme)!;
  return scheme + rest.replace(/\/+$/, '').replace(/\/v1$/i, '').replace(/\/+$/, '');
}

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [baseUrl, setBaseUrlState] = useState(
    () => readStorage(STORAGE_URL) ?? 'http://127.0.0.1:8080',
  );
  const [rememberToken, setRememberTokenState] = useState(initialRememberToken);
  const [token, setTokenState] = useState(
    () => readStorage(STORAGE_TOKEN, rememberToken ? 'local' : 'session') ?? '',
  );
  const rememberRef = useRef(rememberToken);
  const [recentUrls, setRecentUrls] = usePersistentState<string[]>('sidecar.recentUrls', []);
  const [status, setStatus] = useState<ConnectionStatus>('idle');
  const [connectedConfig, setConnectedConfig] = useState<ApiConfig | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<ConnectionErrorKind | null>(null);

  // A pasted token often carries a trailing space or newline, which broke the
  // `?token=` routes — so it is trimmed wherever it is used or saved.
  const config = useMemo<ApiConfig>(
    () => ({ baseUrl: normalizeBaseUrl(baseUrl), token: token.trim() || undefined }),
    [baseUrl, token],
  );

  const setBaseUrl = useCallback((url: string) => {
    setBaseUrlState(url);
    writeStorage(STORAGE_URL, url);
  }, []);

  // The latest token, for setRememberToken; set by setToken itself so a
  // checkbox click right after typing never re-saves an older value.
  const tokenRef = useRef(token);
  const setToken = useCallback((value: string) => {
    tokenRef.current = value;
    setTokenState(value);
    saveToken(value.trim(), rememberRef.current);
  }, []);
  const setRememberToken = useCallback((remember: boolean) => {
    rememberRef.current = remember;
    setRememberTokenState(remember);
    writeStorage(STORAGE_REMEMBER_TOKEN, remember ? '1' : '0');
    saveToken(tokenRef.current.trim(), remember);
  }, []);

  // Attempts can overlap (auto-connect to a dead address timing out long after
  // a manual connect succeeded) — only the newest attempt may write state.
  const attemptRef = useRef(0);

  const connect = useCallback(async () => {
    const attempt = ++attemptRef.current;
    setStatus('connecting');
    setError(null);
    setErrorKind(null);
    logConnectPreflight(config.baseUrl);
    // Only connect has a deadline: a dead address otherwise hangs on
    // "Connecting…" for as long as the browser waits.
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, CONNECT_TIMEOUT_MS);
    try {
      const healthResult = await api.health(config, controller.signal);
      const caps = await api.capabilities(config, controller.signal);
      if (attempt !== attemptRef.current) return;
      setHealth(healthResult);
      setCapabilities(caps);
      setStatus('online');
      // Same phone, same token: keep the snapshot, so a repeat Connect doesn't
      // drop in-flight panel results or restart live sessions.
      setConnectedConfig((previous) =>
        previous && previous.baseUrl === config.baseUrl && previous.token === config.token
          ? previous
          : config,
      );
      setRecentUrls((current) =>
        [config.baseUrl, ...current.filter((url) => url !== config.baseUrl)].slice(0, 5),
      );
      log.info(
        `connected: ${healthResult.app} ${healthResult.version} — up ${healthResult.uptime_s}s, ${caps.length} capabilities (${caps.filter((c) => c.available).length} available)`,
      );
    } catch (err) {
      if (attempt !== attemptRef.current) return;
      // A failed connect (say, a typo in the address) leaves the last good
      // phone's snapshot alone — connectedConfig, health and capabilities —
      // so panels don't change availability and live views keep streaming to
      // that phone; only the status and the error say the attempt failed.
      // The rule for addresses: live views and capability lists use
      // `connectedConfig` (the last phone that answered); one-shot panel
      // requests use `config`, the address as typed, so fixing a typo and
      // pressing a panel's button works without a separate Connect.
      setStatus('offline');
      if (timedOut) {
        setError(`The phone didn't answer within ${CONNECT_TIMEOUT_MS / 1000} s`);
        setErrorKind('network');
      } else {
        setError(err instanceof Error ? err.message : String(err));
        setErrorKind(
          err instanceof ApiError ? (err.status === 401 ? 'unauthorized' : 'other') : 'network',
        );
      }
      logConnectFailure(config.baseUrl, err);
    } finally {
      clearTimeout(timer);
    }
  }, [config, setRecentUrls]);

  // Try the saved address once on mount.
  useEffect(() => {
    void connect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo(
    () => ({
      baseUrl,
      token,
      status,
      health,
      capabilities,
      error,
      errorKind,
      config,
      connectedConfig,
      recentUrls,
      setBaseUrl,
      setToken,
      rememberToken,
      setRememberToken,
      connect,
    }),
    [baseUrl, token, status, health, capabilities, error, errorKind, config, connectedConfig, recentUrls, setBaseUrl, setToken, rememberToken, setRememberToken, connect],
  );

  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>;
}

export function useConnection(): ConnectionState {
  const context = useContext(ConnectionContext);
  if (!context) throw new Error('useConnection must be used inside ConnectionProvider');
  return context;
}
