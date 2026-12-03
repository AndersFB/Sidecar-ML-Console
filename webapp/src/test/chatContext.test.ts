import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../api/types';
import { historyCount, historyLimits, startingHistory, trimHistory } from '../utils/chatContext';

const msg = (role: ChatMessage['role'], content: string): ChatMessage => ({ role, content });

describe('chat context trimming', () => {
  const conversation = [
    msg('system', 'be brief'),
    msg('user', 'u1'),
    msg('assistant', 'a1'),
    msg('user', 'u2'),
    msg('assistant', 'a2'),
    msg('user', 'newest'),
  ];

  it('counts prior turns, not the system prompt or the newest message', () => {
    expect(historyCount(conversation)).toBe(4);
    expect(historyCount([])).toBe(0);
  });

  it('keeps the system prompt and newest message, drops the oldest turns first', () => {
    expect(trimHistory(conversation, 2).map((m) => m.content)).toEqual(['be brief', 'u2', 'a2', 'newest']);
    expect(trimHistory(conversation, 0).map((m) => m.content)).toEqual(['be brief', 'newest']);
  });

  it('never opens the kept history with an assistant reply', () => {
    expect(trimHistory(conversation, 3).map((m) => m.content)).toEqual(['be brief', 'u2', 'a2', 'newest']);
  });

  it('halves down to zero within the attempt budget', () => {
    expect(historyLimits(8)).toEqual([8, 4, 2, 1, 0]);
    expect(historyLimits(100)).toEqual([100, 50, 25, 12, 0]);
    expect(historyLimits(0)).toEqual([0]);
  });

  it('starts from the size that last fit plus the new pair', () => {
    expect(startingHistory(40, null)).toBe(40);
    expect(startingHistory(40, 6)).toBe(8);
    expect(startingHistory(4, 6)).toBe(4);
  });
});
