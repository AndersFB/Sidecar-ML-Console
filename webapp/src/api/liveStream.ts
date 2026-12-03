import { joinUrl, type ApiConfig } from './client';
import { log } from '../utils/log';
import type { VoiceParameters } from './types';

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
  sendMedia(bytes: ArrayBuffer | Uint8Array): void {
    if (!this.isOpen) return;
    this.socket?.send(bytes);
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
