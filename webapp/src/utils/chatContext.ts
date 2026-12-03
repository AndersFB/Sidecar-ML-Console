import { ApiError } from '../api/client';
import type { ChatMessage } from '../api/types';

/**
 * Fits a chat request into the on-device model's ~4k-token context.
 *
 * There is no token count for a whole conversation, so the chat panel trims on
 * the phone's own `400 context_length_exceeded` and retries with less history,
 * halving it each time. These are the pure pieces of that loop.
 */

/** Total tries per send, the untrimmed one included. */
export const MAX_FIT_ATTEMPTS = 5;

export function isContextOverflow(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'context_length_exceeded';
}

function isInstruction(message: ChatMessage): boolean {
  return message.role === 'system';
}

/** Prior user/assistant messages: everything but instructions and the newest message. */
export function historyCount(messages: ChatMessage[]): number {
  if (messages.length === 0) return 0;
  return messages.slice(0, -1).filter((message) => !isInstruction(message)).length;
}

/**
 * `messages` with only the newest `limit` prior turns. Instructions and the
 * newest message are always kept; the oldest turns go first. Kept history
 * never opens with an assistant reply, so the context starts with a user turn.
 */
export function trimHistory(messages: ChatMessage[], limit: number): ChatMessage[] {
  if (messages.length === 0) return messages;
  const newest = messages[messages.length - 1];
  const prior = messages.slice(0, -1);
  const history = prior.filter((message) => !isInstruction(message));
  let keep = Math.max(0, Math.min(limit, history.length));
  if (keep > 0 && history[history.length - keep].role === 'assistant') keep -= 1;
  let toDrop = history.length - keep;
  const result: ChatMessage[] = [];
  for (const message of prior) {
    if (!isInstruction(message) && toDrop > 0) {
      toDrop -= 1;
      continue;
    }
    result.push(message);
  }
  result.push(newest);
  return result;
}

/**
 * History size for the first try of a send: everything, or — once a trimmed
 * request has fit — that size plus the turn pair added since, if smaller.
 */
export function startingHistory(full: number, lastFit: number | null): number {
  if (lastFit === null) return full;
  return Math.min(full, Math.max(0, lastFit) + 2);
}

/**
 * History sizes to try, in order: the start size, then halving, ending at 0
 * (the newest message alone with the instructions). At most `maxAttempts`.
 */
export function historyLimits(start: number, maxAttempts = MAX_FIT_ATTEMPTS): number[] {
  const attempts = Math.max(1, maxAttempts);
  const limits = [Math.max(0, start)];
  while (limits[limits.length - 1] > 0 && limits.length < attempts - 1) {
    limits.push(Math.floor(limits[limits.length - 1] / 2));
  }
  if (limits[limits.length - 1] !== 0) {
    if (limits.length === attempts) limits.pop();
    limits.push(0);
  }
  return limits;
}
