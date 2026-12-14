import type { ApiConfig } from './client';
import { ApiError, joinUrl } from './client';
import type { ChatChunk, ChatMessage } from './types';
import { log } from '../utils/log';

/** Thrown when the stream ends without `[DONE]`: the answer is incomplete. */
export const STREAM_CUT_OFF = 'stream_cut_off';

/**
 * Streams a chat completion over SSE. EventSource can't POST, so this parses
 * `data:` frames from a fetch ReadableStream — frames may arrive split across
 * network chunks. Resolves with the last `finish_reason` seen ("length" means
 * the answer hit max_tokens). The phone always ends a stream with `[DONE]`,
 * so a stream that just stops was cut off and rejects with STREAM_CUT_OFF.
 */
export async function streamChat(
  config: ApiConfig,
  body: { messages: ChatMessage[]; max_tokens?: number },
  onDelta: (text: string) => void,
  signal?: AbortSignal,
): Promise<{ finishReason?: string }> {
  const url = joinUrl(config.baseUrl, '/v1/chat/completions');
  log.info(`→ POST ${url} (SSE stream)`);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}),
      },
      body: JSON.stringify({ ...body, stream: true }),
      signal,
    });
  } catch (error) {
    log.error(`✕ POST ${url} (SSE stream) failed:`, error);
    throw error;
  }

  if (!response.ok || !response.body) {
    let message = `HTTP ${response.status}`;
    let code = 'http_error';
    try {
      const errorBody = await response.json();
      message = errorBody?.error?.message ?? message;
      code = errorBody?.error?.code ?? code;
    } catch {
      // ignore
    }
    log.warn(`← ${response.status} POST /v1/chat/completions (stream) [${code}]: ${message}`);
    throw new ApiError(response.status, code, message);
  }

  let finishReason: string | undefined;
  for await (const data of parseSSEStream(response.body)) {
    if (data === '[DONE]') {
      log.info('← SSE stream complete');
      return { finishReason };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      continue;
    }
    // Mid-stream errors arrive as an error envelope event.
    const asError = parsed as { error?: { code?: string; message?: string } };
    if (asError.error) {
      throw new ApiError(500, asError.error.code ?? 'stream_error', asError.error.message ?? 'stream error');
    }
    const chunk = parsed as ChatChunk;
    const choice = chunk.choices?.[0];
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    const delta = choice?.delta?.content;
    if (delta) onDelta(delta);
  }
  log.warn('← SSE stream ended without [DONE]');
  throw new ApiError(0, STREAM_CUT_OFF, 'The answer was cut off: the connection to the phone ended before it finished.');
}

/**
 * Yields the payload of each event, handling chunk-boundary splits. The SSE
 * spec allows CRLF, LF or CR line endings — all are normalized to LF — and
 * joins the `data:` lines of one event with LF. Stopping early (the caller
 * returns at `[DONE]`) cancels the body, so the connection is not left open.
 */
export async function* parseSSEStream(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  let buffer = '';
  // A chunk-final CR is held back: it may be half of a CRLF pair whose LF
  // arrives in the next chunk.
  let carry = '';
  let ended = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        if (carry) buffer += '\n';
      } else {
        let text = carry + decoder.decode(value, { stream: true });
        carry = '';
        if (text.endsWith('\r')) {
          carry = '\r';
          text = text.slice(0, -1);
        }
        buffer += text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      }

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data: string[] = [];
        for (const line of frame.split('\n')) {
          if (line.startsWith('data: ')) {
            data.push(line.slice(6));
          } else if (line.startsWith('data:')) {
            data.push(line.slice(5).trimStart());
          }
        }
        if (data.length > 0) yield data.join('\n');
        boundary = buffer.indexOf('\n\n');
      }

      if (done) {
        ended = true;
        break;
      }
    }
  } finally {
    if (!ended) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
