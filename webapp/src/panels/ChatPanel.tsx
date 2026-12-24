import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { streamChat } from '../api/sse';
import type { ChatMessage } from '../api/types';
import { ConfirmButton } from '../components/ConfirmButton';
import { Button, ErrorBanner, inputClass } from '../components/Primitives';
import { useConnection } from '../state/ConnectionContext';
import {
  historyCount,
  historyLimits,
  isContextOverflow,
  startingHistory,
  trimHistory,
} from '../utils/chatContext';
import { useCloseWhenUnavailable } from '../utils/useCloseWhenHidden';
import { usePersistentState } from '../utils/usePersistentState';

/** ~100 exchanges. Persistence silently stops at the ~5 MB localStorage
 * quota, and every persisted write re-serializes the whole transcript — so
 * the transcript keeps only the newest messages. */
const MAX_MESSAGES = 200;

const TRIM_NOTE = "Earlier messages were left out to fit the model's memory.";
const LENGTH_NOTE = 'Answer cut off at max_tokens.';
const DOES_NOT_FIT =
  "This message doesn't fit in the on-device model's memory, even without the earlier conversation. Clear the conversation or send a shorter message.";

/** The roles the transcript sends back; a saved 'tool' turn would fail every send. */
const CHAT_ROLES: readonly string[] = ['user', 'assistant', 'system'];

const hasChatRole = (message: ChatMessage) => CHAT_ROLES.includes(message.role);

/** A saved transcript that isn't a list of messages (corrupt or foreign) is ignored. */
function isChatHistory(value: unknown): value is ChatMessage[] {
  return (
    Array.isArray(value) &&
    value.every(
      (message) =>
        typeof message === 'object' &&
        message !== null &&
        typeof (message as ChatMessage).role === 'string' &&
        typeof (message as ChatMessage).content === 'string',
    )
  );
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export function ChatPanel() {
  const { config } = useConnection();
  const [messages, setMessages] = usePersistentState<ChatMessage[]>(
    'sidecar.chat.history',
    [],
    isChatHistory,
  );
  // Turns with another role (say 'tool', from a hand-edited or foreign save)
  // are dropped: the phone rejects them, so every later send would fail.
  useEffect(() => {
    setMessages((current) => (current.every(hasChatRole) ? current : current.filter(hasChatRole)));
  }, [setMessages]);
  const [input, setInput] = useState('');
  const [system, setSystem] = usePersistentState(
    'sidecar.chat.system',
    'You are a concise, helpful assistant.',
  );
  const [useStreaming, setUseStreaming] = usePersistentState('sidecar.chat.stream', true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  // Bumped by Clear, so a request still in flight can tell it was cleared.
  const clearCountRef = useRef(0);
  // History size of the last trimmed request that fit the model's window;
  // later sends start from there instead of overflowing again first.
  const lastFitRef = useRef<number | null>(null);
  // A different system prompt changes what fits, so the remembered size is stale.
  useEffect(() => {
    lastFitRef.current = null;
  }, [system]);
  // The input as of the latest render, for deciding after a failed send.
  const inputRef = useRef(input);
  inputRef.current = input;
  // A greyed-out panel disables Stop, so end a running stream here instead.
  useCloseWhenUnavailable(() => abortRef.current?.abort());

  const clearConversation = () => {
    clearCountRef.current += 1;
    lastFitRef.current = null;
    abortRef.current?.abort();
    setMessages([]);
    setError(null);
    setNotes([]);
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setError(null);
    setNotes([]);
    setInput('');
    const clearCount = clearCountRef.current;
    const cleared = () => clearCountRef.current !== clearCount;
    const userMessage: ChatMessage = { role: 'user', content: text };
    const history = [...messages, userMessage].slice(-MAX_MESSAGES);
    setMessages(history);
    setBusy(true);

    const outbound: ChatMessage[] = system.trim()
      ? [{ role: 'system', content: system.trim() }, ...history]
      : history;
    const fullHistory = historyCount(outbound);
    const limits = historyLimits(startingHistory(fullHistory, lastFitRef.current));
    const controller = new AbortController();
    abortRef.current = controller;
    let replyStarted = false;

    const note = (line: string) =>
      setNotes((current) => (current.includes(line) ? current : [...current, line]));

    try {
      if (useStreaming) {
        const assistantSeed: ChatMessage = { role: 'assistant', content: '' };
        setMessages([...history, assistantSeed].slice(-MAX_MESSAGES));
      }
      for (let index = 0; index < limits.length; index += 1) {
        const request = trimHistory(outbound, limits[index]);
        const sentHistory = historyCount(request);
        // The request fit: remember its size, and say when turns were left out.
        const markFit = () => {
          if (sentHistory < fullHistory) note(TRIM_NOTE);
          if (sentHistory < fullHistory || lastFitRef.current !== null) {
            lastFitRef.current = sentHistory;
          }
        };
        try {
          if (useStreaming) {
            const { finishReason } = await streamChat(
              config,
              { messages: request },
              (delta) => {
                // A delta that lands after Clear (before the abort does) must
                // not remember a fit for the conversation that was cleared.
                if (!replyStarted && !cleared()) {
                  replyStarted = true;
                  markFit();
                }
                setMessages((current) => {
                  // The user can clear the conversation mid-stream; drop late deltas.
                  const last = current[current.length - 1];
                  if (!last || last.role !== 'assistant') return current;
                  const next = [...current];
                  next[next.length - 1] = { ...last, content: last.content + delta };
                  return next;
                });
              },
              controller.signal,
            );
            if (!replyStarted && !cleared()) markFit();
            if (finishReason === 'length') note(LENGTH_NOTE);
          } else {
            const response = await api.chat(config, request, undefined, controller.signal);
            // Cleared while the request was out: don't bring the old conversation back.
            if (cleared() || controller.signal.aborted) return;
            markFit();
            const choice = response.choices[0];
            const assistantMessage: ChatMessage = {
              role: 'assistant',
              content: choice?.message.content ?? '',
            };
            setMessages([...history, assistantMessage].slice(-MAX_MESSAGES));
            if (choice?.finish_reason === 'length') note(LENGTH_NOTE);
          }
          break;
        } catch (err) {
          if (!isContextOverflow(err) || replyStarted || cleared()) throw err;
          if (index === limits.length - 1) throw new Error(DOES_NOT_FIT);
          // Too long for the model: retry with the older turns left out.
        }
      }
    } catch (err) {
      if (!isAbort(err) && !cleared()) {
        setError(err instanceof Error ? err.message : String(err));
        if (!replyStarted && !inputRef.current.trim()) {
          // Nothing came back: take the message out of the transcript (so it
          // isn't sent again as a second user turn) and give it back to edit.
          setMessages((current) => {
            const at = current.lastIndexOf(userMessage);
            return at === -1 ? current : current.slice(0, at);
          });
          setInput(text);
        }
        // If the user already typed the next message, the failed one stays in
        // the transcript (the error marks it) rather than being lost.
        // After the first token the partial answer stays, with the error below it.
      }
    } finally {
      // Stop before the first token (or a stream with no text) left the empty
      // placeholder reply behind — a pulsing cursor that was saved and came
      // back on every reload, and an empty assistant turn sent with the next
      // message.
      setMessages((current) => {
        const last = current[current.length - 1];
        return last && last.role === 'assistant' && last.content === '' ? current.slice(0, -1) : current;
      });
      setBusy(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <details className="card p-3 text-sm">
        <summary className="cursor-pointer text-xs text-ink-2">System prompt</summary>
        <textarea
          className={`${inputClass} mt-2 w-full`}
          rows={2}
          value={system}
          onChange={(event) => setSystem(event.target.value)}
        />
      </details>

      <div
        className="card flex min-h-72 flex-col gap-3 p-4"
        data-testid="chat-transcript"
        role="log"
        aria-label="Conversation"
      >
        {messages.length === 0 && (
          <p className="m-auto text-sm text-ink-3">
            Talk to the Apple Intelligence model running on the iPhone. Works with any OpenAI
            SDK too — point it at <code className="font-mono">{config.baseUrl}/v1</code>.
          </p>
        )}
        {messages.map((message, index) => (
          <div
            key={index}
            dir="auto"
            className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
              message.role === 'user'
                ? 'self-end bg-indigo-a/30'
                : 'self-start border border-line bg-panel-2'
            }`}
          >
            {message.content || <span className="animate-pulse text-ink-3">▋</span>}
          </div>
        ))}
      </div>

      {notes.map((text) => (
        <p key={text} className="text-xs text-ink-3">
          {text}
        </p>
      ))}

      {error && <ErrorBanner message={error} />}

      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <input
          className={`${inputClass} flex-1`}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Message the on-device model…"
          aria-label="Chat message"
        />
        {busy ? (
          <Button variant="danger" onClick={() => abortRef.current?.abort()}>
            Stop
          </Button>
        ) : (
          <Button type="submit" disabled={busy || !input.trim()}>
            Send
          </Button>
        )}
      </form>

      <div className="flex items-center justify-between text-xs text-ink-3">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={useStreaming}
            onChange={(event) => setUseStreaming(event.target.checked)}
          />
          Stream tokens (SSE)
        </label>
        <ConfirmButton
          variant="link"
          question="Delete the whole conversation?"
          confirmLabel="Yes, delete"
          onConfirm={clearConversation}
          needed={messages.length > 0}
        >
          Clear conversation
        </ConfirmButton>
      </div>
    </div>
  );
}
