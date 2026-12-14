import { joinUrl, type ApiConfig } from './client';
import { log } from '../utils/log';
import type { FaceParameters, VoiceParameters } from './types';

/**
 * Client for the phone's live routes.
 *
 * Two directions, two transports:
 *
 * - **Ingest** (`GET /v1/{voice,face}/stream`) is a WebSocket. Binary frames
 *   carry media, text frames carry JSON control, so the effect can be retuned
 *   mid-stream without interrupting the media — the entire reason to stream
 *   rather than post a file.
 * - **Broadcast** (`GET /v1/{voice,face}/broadcast`) is a plain chunked GET of
 *   the *phone's own* camera/mic, consumed by an `<img>` or `<audio>` element.
 *
 * Both accept the bearer token as `?token=` instead of a header, because a
 * browser can set neither on a WebSocket handshake nor on `<img src>`. The
 * server scopes that fallback to exactly these four paths.
 */

/**
 * Absolute http(s) URL for a streaming route, carrying the token as a query.
 * Null while the address isn't a usable http(s) URL ("http://", "ftp://x"):
 * the views call this during render, where a throw blanked the whole app.
 */
export function streamUrl(
  config: ApiConfig,
  path: string,
  params: Record<string, string | number | undefined> = {},
): string | null {
  let url: URL;
  try {
    // The address alone must parse: "http://" + path would otherwise be read
    // leniently as a host named after the path's first segment.
    const base = new URL(config.baseUrl);
    if ((base.protocol !== 'http:' && base.protocol !== 'https:') || !base.hostname) return null;
    url = new URL(joinUrl(config.baseUrl, path));
  } catch {
    return null;
  }
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  if (config.token) url.searchParams.set('token', config.token);
  return url.toString();
}

/** Same, as a ws(s) URL for the WebSocket ingest routes; null when invalid. */
export function liveSocketUrl(config: ApiConfig, path: string): string | null {
  const http = streamUrl(config, path);
  if (http === null) return null;
  const url = new URL(http);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

/** Shown when a live view starts against an address that can't be a URL. */
export const INVALID_ADDRESS_MESSAGE =
  'The phone address isn’t valid. Enter it as shown on the phone (http://192.168.1.x:8080) and connect.';

/**
 * The `parameters` control frame for `/v1/voice/stream`.
 *
 * On the stream that message is a partial update: a key the frame leaves out
 * keeps its current value on the phone, and only an explicit `null` resets it.
 * The console always sends the whole set, so the preset names go out as `null`
 * when unset — otherwise switching from a preset with a reverb or distortion
 * preset to one without would leave the old name active on the phone.
 */
export function voiceParametersMessage(parameters: VoiceParameters) {
  return {
    type: 'parameters',
    parameters: {
      ...parameters,
      distortion_preset: parameters.distortion_preset ?? null,
      reverb_preset: parameters.reverb_preset ?? null,
    },
  };
}

/**
 * The `parameters` control frame for `/v1/face/stream`.
 *
 * Same merge rules as the voice stream: a key the frame leaves out keeps its
 * current value on the phone, and only an explicit `null` resets it. The
 * console always sends the whole set, so an unset `style` goes out as `null` —
 * otherwise switching from a styled preset (Cartoon) to an unstyled one would
 * leave the old style active on the phone.
 */
export function faceParametersMessage(parameters: FaceParameters) {
  return {
    type: 'parameters',
    parameters: { ...parameters, style: parameters.style ?? null },
  };
}

/** Server → client text frames. */
export interface LiveStatus {
  type: 'ready' | 'error' | string;
  message?: string;
  session?: string;
}

export interface LiveSocketHandlers {
  /** The slot was claimed; the stream is open for media. */
  onReady?: (session: string | undefined) => void;
  /**
   * The socket itself failed (handshake / upgrade refused, network gone).
   * Fatal: a close follows.
   */
  onError?: (message: string) => void;
  /**
   * An `{"type":"error"}` frame. A socket has no status code once it is open,
   * so the phone reports problems as messages — and most are not fatal: a
   * malformed control frame, an unknown preset or a wrongly typed value is
   * answered with one and the connection stays open. When the phone does end
   * the session (slot already taken, 30 s idle reap) a close follows the
   * frame, so only `onClose` means the stream is over.
   */
  onServerError?: (message: string) => void;
  onMedia?: (data: ArrayBuffer) => void;
  onClose?: () => void;
}

/**
 * The server reaps a session that sends nothing for 30 s. Anything at all
 * counts as activity, so a re-send of the current parameters well inside that
 * window keeps a paused stream alive without a bespoke ping frame.
 */
const KEEPALIVE_MS = 10_000;

export class LiveSocket {
  private socket: WebSocket | null = null;
  private keepalive: number | null = null;
  private lastControl: unknown = null;
  private closed = false;

  static readonly MAX_BUFFERED_BYTES = 256 * 1024;

  constructor(url: string, private handlers: LiveSocketHandlers) {
    log.info(`→ WS ${url.replace(/token=[^&]*/, 'token=***')}`);
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;

    socket.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
      if (typeof event.data === 'string') {
        this.handleStatus(event.data);
      } else {
        this.handlers.onMedia?.(event.data);
      }
    };
    socket.onerror = () => {
      // The browser deliberately withholds the cause of a socket failure, so
      // the address is the only actionable thing left to say.
      if (!this.closed) this.handlers.onError?.('Could not reach the phone’s live stream.');
    };
    socket.onclose = () => {
      this.stopKeepalive();
      if (!this.closed) {
        this.closed = true;
        this.handlers.onClose?.();
      }
    };
    this.keepalive = window.setInterval(() => this.touch(), KEEPALIVE_MS);
  }

  private handleStatus(text: string) {
    let status: LiveStatus;
    try {
      status = JSON.parse(text) as LiveStatus;
    } catch {
      log.warn(`live stream sent an unparseable status frame: ${text}`);
      return;
    }
    if (status.type === 'ready') {
      log.info(`live session ready (${status.session ?? 'no id'})`);
      this.handlers.onReady?.(status.session);
    } else if (status.type === 'error') {
      log.warn(`live stream error: ${status.message ?? 'unknown'}`);
      this.handlers.onServerError?.(status.message ?? 'The phone reported a stream error.');
    }
  }

  get isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /** Sends a JSON control frame and remembers it for the keepalive. */
  send(control: unknown): void {
    if (!this.isOpen) return;
    this.lastControl = control;
    this.socket?.send(JSON.stringify(control));
  }

  /** Sends a binary media frame — PCM16 chunks for voice, JPEG for face. */
  /** Whether the frame was sent; false when closed or skipped (backed up). */
  sendMedia(bytes: ArrayBuffer | Uint8Array): boolean {
    if (!this.isOpen || !this.socket) return false;
    // On a half-dead link the socket still reads OPEN and the browser queues
    // every frame (mic PCM is ~90 KB/s), then flushes them late in a burst.
    // Live media is worthless late: skip frames while the queue is backed up.
    if (this.socket.bufferedAmount > LiveSocket.MAX_BUFFERED_BYTES) return false;
    this.socket.send(bytes);
    return true;
  }

  /** Re-sends the last control frame purely to reset the server's idle clock. */
  private touch(): void {
    if (this.isOpen && this.lastControl !== null) {
      this.socket?.send(JSON.stringify(this.lastControl));
    }
  }

  private stopKeepalive(): void {
    if (this.keepalive !== null) {
      clearInterval(this.keepalive);
      this.keepalive = null;
    }
  }

  close(): void {
    this.closed = true;
    this.stopKeepalive();
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close();
  }
}

/** Shown when a live session ends because the phone can no longer be reached. */
export const CONNECTION_LOST_MESSAGE = 'Connection to the phone was lost.';

/**
 * Wait before each reconnect attempt after a live session drops. The length is
 * the number of attempts; after the last one fails the session ends.
 *
 * The total (~39 s) deliberately outlasts the phone's 30 s idle reap: after a
 * silent drop the phone still holds the dead session's slot and rejects every
 * attempt as "slot taken" until the reaper frees it.
 */
export const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 8000, 8000, 8000] as const;

/**
 * How long a reconnect attempt may take to claim the slot before it counts as
 * failed, so a connect that hangs cannot stall the backoff.
 */
export const RECONNECT_ATTEMPT_TIMEOUT_MS = 5000;

/**
 * An error frame ends the session only when the close follows it at once —
 * the phone sends its reason and closes. A close later than this after an
 * error frame (a rejected parameter, say) is an ordinary drop.
 */
const FATAL_ERROR_WINDOW_MS = 1000;

/**
 * How long a reconnected session must stay up before the attempt count starts
 * over. A phone that accepts, sends `ready` and drops again at once would
 * otherwise be retried every second forever.
 */
export const STABLE_SESSION_MS = 10_000;

/** The notice a live view shows while it waits to reconnect. */
export function reconnectingNotice(attempt: number): string {
  return `Connection lost — reconnecting… (attempt ${attempt} of ${RECONNECT_DELAYS_MS.length})`;
}

export interface ReconnectingLiveSocketHandlers {
  /**
   * The phone claimed the slot — on the first connect and again after every
   * reconnect. A new socket starts with no state on the phone, so this is
   * where the format and the current parameters are (re)sent.
   */
  onReady?: () => void;
  onMedia?: (data: ArrayBuffer) => void;
  /** A non-fatal `{"type":"error"}` frame; the session keeps running. */
  onServerError?: (message: string) => void;
  /**
   * The session dropped and attempt `attempt` (1-based) is scheduled. Capture
   * keeps running; media sent meanwhile goes nowhere.
   */
  onReconnecting?: (attempt: number) => void;
  /** The session is over; the view stops and releases its devices. */
  onStop?: (message: string) => void;
}

/**
 * A `LiveSocket` that survives a dropped connection.
 *
 * What counts as a drop: the socket closes after the session was live (a
 * `ready` frame arrived at least once), without the caller closing it and
 * without an error frame just before the close. Then it reconnects after
 * `RECONNECT_DELAYS_MS`, and gives up with `CONNECTION_LOST_MESSAGE` once all
 * attempts have failed. A reconnect that then stays up for
 * `STABLE_SESSION_MS` starts the count over.
 *
 * A reconnect attempt that the phone rejects before `ready` (an error frame,
 * then a close) is just a failed attempt: it is the phone still holding the
 * dropped session's slot until its idle reaper frees it. The frame is logged,
 * not shown, so the reconnect notice stays up.
 *
 * What still stops at once, as before reconnecting existed:
 * - a close right after an error frame on a live session, or on the first
 *   connect — the phone ended or refused the session on purpose (slot taken
 *   by another client, idle reap), so its message is the reason;
 * - a failure before the session was ever live (wrong address, handshake
 *   refused): there is nothing to get back to.
 *
 * A socket failure (`onerror`) once the session has been live is treated as
 * part of the drop, since browsers fire it ahead of an abnormal close. Each
 * reconnect attempt gets `RECONNECT_ATTEMPT_TIMEOUT_MS` to claim the slot.
 * When the last attempt fails, the session stops with the phone's latest
 * refusal message if an attempt got one.
 */
export class ReconnectingLiveSocket {
  private socket: LiveSocket | null = null;
  private timer: number | null = null;
  private connectTimer: number | null = null;
  private attempt = 0;
  /** When the current socket sent `ready` (0 while it has not). */
  private liveSince = 0;
  private established = false;
  private finished = false;
  /** The phone's reason for refusing the latest reconnect attempt, if it gave one. */
  private lastRefusal: string | null = null;

  constructor(private url: string, private handlers: ReconnectingLiveSocketHandlers) {
    this.connect();
  }

  private connect(): void {
    this.timer = null;
    let lastServerError: string | null = null;
    let lastServerErrorAt = 0;
    let failed = false;
    // A reconnect attempt that has not claimed the slot yet.
    const retrying = this.established;
    let live = false;
    const socket: LiveSocket = new LiveSocket(this.url, {
      onReady: () => {
        if (this.socket !== socket) return;
        this.clearConnectTimer();
        this.established = true;
        live = true;
        lastServerError = null;
        this.lastRefusal = null;
        this.liveSince = Date.now();
        this.handlers.onReady?.();
      },
      onMedia: (data) => {
        if (this.socket !== socket) return;
        lastServerError = null;
        this.handlers.onMedia?.(data);
      },
      onServerError: (message) => {
        if (this.socket !== socket) return;
        lastServerError = message;
        lastServerErrorAt = Date.now();
        if (retrying && !live) {
          this.lastRefusal = message;
          log.warn(`reconnect attempt ${this.attempt} refused: ${message}`);
          return;
        }
        this.handlers.onServerError?.(message);
      },
      onError: (message) => {
        if (this.socket !== socket || this.established) return;
        failed = true;
        this.stop(message);
      },
      onClose: () => {
        if (this.socket !== socket || this.finished || failed) return;
        this.socket = null;
        this.clearConnectTimer();
        // The phone ends a session on purpose by sending its reason and
        // closing at once; an older error frame (a rejected parameter) was
        // not fatal, so a close long after it is an ordinary drop.
        const fatal =
          lastServerError !== null && Date.now() - lastServerErrorAt <= FATAL_ERROR_WINDOW_MS;
        if (fatal && !(retrying && !live)) this.stop(lastServerError!);
        else if (!this.established) this.stop(CONNECTION_LOST_MESSAGE);
        else {
          if (live && Date.now() - this.liveSince >= STABLE_SESSION_MS) this.attempt = 0;
          this.scheduleReconnect();
        }
      },
    });
    this.socket = socket;
    if (retrying) {
      // A connect that hangs (no reset, just silence) would sit on one attempt
      // for the browser's own, much longer, timeout.
      this.connectTimer = window.setTimeout(() => {
        this.connectTimer = null;
        if (this.socket !== socket || this.finished || live) return;
        log.warn(`reconnect attempt ${this.attempt} timed out`);
        this.socket = null;
        socket.close();
        this.scheduleReconnect();
      }, RECONNECT_ATTEMPT_TIMEOUT_MS);
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.attempt >= RECONNECT_DELAYS_MS.length) {
      this.stop(this.lastRefusal ?? CONNECTION_LOST_MESSAGE);
      return;
    }
    const delay = RECONNECT_DELAYS_MS[this.attempt];
    this.attempt += 1;
    log.warn(`live stream dropped; reconnect attempt ${this.attempt} in ${delay} ms`);
    this.handlers.onReconnecting?.(this.attempt);
    this.timer = window.setTimeout(() => this.connect(), delay);
  }

  private stop(message: string): void {
    this.close();
    this.handlers.onStop?.(message);
  }

  /** True while the current socket is open (false during a backoff wait). */
  get isOpen(): boolean {
    return this.socket?.isOpen ?? false;
  }

  send(control: unknown): void {
    this.socket?.send(control);
  }

  sendMedia(bytes: ArrayBuffer | Uint8Array): boolean {
    return this.socket?.sendMedia(bytes) ?? false;
  }

  /** Ends the session for good: cancels a pending reconnect, closes the socket. */
  close(): void {
    this.finished = true;
    this.clearConnectTimer();
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }
}
