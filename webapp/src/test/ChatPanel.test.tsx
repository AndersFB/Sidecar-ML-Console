import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import App from '../App';
import { ConnectionProvider } from '../state/ConnectionContext';
import { BASE } from './msw/handlers';
import { server } from './msw/server';

describe('ChatPanel (non-streaming)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('sends a message and renders the assistant reply', async () => {
    render(
      <ConnectionProvider>
        <App />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());

    // Switch off streaming so the MSW JSON handler is used.
    await userEvent.click(screen.getByLabelText(/Stream tokens/));

    const input = screen.getByLabelText('Chat message');
    await userEvent.type(input, 'ping');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('Pong from the phone!')).toBeInTheDocument();
    expect(screen.getByText('ping')).toBeInTheDocument();
  });

  it('stays cleared when the conversation is cleared mid-stream', async () => {
    const encoder = new TextEncoder();
    let push!: (data: string) => void;
    let close!: () => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (data) => controller.enqueue(encoder.encode(`data: ${data}\n\n`));
        close = () => controller.close();
      },
    });
    server.use(
      http.post(`${BASE}/v1/chat/completions`, () =>
        new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream' } }),
      ),
    );

    render(
      <ConnectionProvider>
        <App />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());

    await userEvent.type(screen.getByLabelText('Chat message'), 'tell me a story');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    push('{"choices":[{"delta":{"content":"Once"}}]}');
    expect(await screen.findByText('Once')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Clear conversation' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));

    // Deltas still in flight must not crash or resurrect the cleared history.
    push('{"choices":[{"delta":{"content":" upon a time"}}]}');
    push('[DONE]');
    close();

    // Wait for the stream to finish (Stop reverts to Send); a crash in the
    // delta updater would unmount the tree here instead.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument());
    expect(screen.getByText(/Talk to the Apple Intelligence model/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('tell me a story')).not.toBeInTheDocument();
    expect(screen.queryByText(/Once/)).not.toBeInTheDocument();
  });

  it('a reply with no text leaves no empty bubble behind', async () => {
    // Before, the placeholder reply stayed when no text arrived (Stop before
    // the first token, or a stream that ended empty): a pulsing cursor,
    // saved and shown again on every reload.
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    server.use(
      http.post(`${BASE}/v1/chat/completions`, () =>
        new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream' } }),
      ),
    );
    render(
      <ConnectionProvider>
        <App />
      </ConnectionProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());

    await userEvent.type(screen.getByLabelText('Chat message'), 'hello');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument());
    expect(screen.getByText('hello')).toBeInTheDocument();
    expect(screen.queryByText('▋')).not.toBeInTheDocument();
    // Saving is batched, so wait for it.
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('sidecar.chat.history') ?? '[]') as { content: string }[];
      expect(saved.map((message) => message.content)).toEqual(['hello']);
    });
  });
});

/** A streaming chat handler the test drives frame by frame. */
function controlledStream() {
  const encoder = new TextEncoder();
  let push!: (data: string) => void;
  let close!: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (data) => controller.enqueue(encoder.encode(`data: ${data}\n\n`));
      close = () => controller.close();
    },
  });
  server.use(
    http.post(`${BASE}/v1/chat/completions`, () =>
      new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream' } }),
    ),
  );
  return { push: (data: string) => push(data), close: () => close() };
}

const delta = (text: string) => JSON.stringify({ choices: [{ delta: { content: text } }] });

async function renderChat() {
  render(
    <ConnectionProvider>
      <App />
    </ConnectionProvider>,
  );
  await waitFor(() => expect(screen.getByText(/Online/)).toBeInTheDocument());
}

async function sendMessage(text: string) {
  await userEvent.type(screen.getByLabelText('Chat message'), text);
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));
}

const sendButtonBack = () =>
  waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument());

describe('ChatPanel failures', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('keeps the partial answer and shows the error when the stream fails mid-answer', async () => {
    const stream = controlledStream();
    await renderChat();
    await sendMessage('tell me a story');
    stream.push(delta('Once upon'));
    expect(await screen.findByText('Once upon')).toBeInTheDocument();
    stream.push(JSON.stringify({ error: { code: 'generation_failed', message: 'The model stopped.' } }));
    stream.push('[DONE]');
    stream.close();

    expect(await screen.findByText('The model stopped.')).toBeInTheDocument();
    expect(screen.getByText('Once upon')).toBeInTheDocument();
    expect(screen.getByText('tell me a story')).toBeInTheDocument();
  });

  it('marks a stream that ends without [DONE] as cut off', async () => {
    const stream = controlledStream();
    await renderChat();
    await sendMessage('hello');
    stream.push(delta('Half an ans'));
    expect(await screen.findByText('Half an ans')).toBeInTheDocument();
    stream.close();

    expect(await screen.findByRole('alert')).toHaveTextContent(/cut off/);
    expect(screen.getByText('Half an ans')).toBeInTheDocument();
  });

  it('notes an answer that stopped at max_tokens', async () => {
    const stream = controlledStream();
    await renderChat();
    await sendMessage('hello');
    stream.push(delta('A long'));
    stream.push(JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] }));
    stream.push('[DONE]');
    stream.close();

    expect(await screen.findByText('Answer cut off at max_tokens.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([true, false])(
    'an error before any reply puts the text back and drops the message (streaming %s)',
    async (streaming) => {
      server.use(
        http.post(`${BASE}/v1/chat/completions`, () =>
          HttpResponse.json({ error: { code: 'busy', message: 'The model is busy.' } }, { status: 429 }),
        ),
      );
      await renderChat();
      if (!streaming) await userEvent.click(screen.getByLabelText(/Stream tokens/));
      await sendMessage('are you there');

      expect(await screen.findByText('The model is busy.')).toBeInTheDocument();
      expect(screen.getByLabelText('Chat message')).toHaveValue('are you there');
      // Not left in the transcript, where the next send would repeat it.
      expect(screen.queryByText('are you there', { selector: 'div' })).not.toBeInTheDocument();
      await waitFor(() => {
        const saved = JSON.parse(localStorage.getItem('sidecar.chat.history') ?? '[]') as unknown[];
        expect(saved).toEqual([]);
      });
    },
  );

  it('keeps the failed message when the user already typed the next one', async () => {
    let fail!: () => void;
    server.use(
      http.post(
        `${BASE}/v1/chat/completions`,
        () =>
          new Promise<Response>((resolve) => {
            fail = () =>
              resolve(HttpResponse.json({ error: { code: 'busy', message: 'The model is busy.' } }, { status: 429 }));
          }),
      ),
    );
    await renderChat();
    await sendMessage('first question');
    await waitFor(() => expect(fail).toBeDefined());
    await userEvent.type(screen.getByLabelText('Chat message'), 'second question');
    fail();

    expect(await screen.findByText('The model is busy.')).toBeInTheDocument();
    // Neither is lost: the failed one stays in the transcript, the new one in the input.
    expect(screen.getByText('first question', { selector: 'div' })).toBeInTheDocument();
    expect(screen.getByLabelText('Chat message')).toHaveValue('second question');
  });

  it('Stop mid-stream ends the request and keeps the answer so far', async () => {
    const stream = controlledStream();
    await renderChat();
    await sendMessage('count');
    stream.push(delta('One, two'));
    expect(await screen.findByText('One, two')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));

    await sendButtonBack();
    expect(screen.getByText('One, two')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('Clear mid-stream aborts the stream', async () => {
    const stream = controlledStream();
    await renderChat();
    await sendMessage('count');
    stream.push(delta('One'));
    expect(await screen.findByText('One')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear conversation' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));

    // The stream never ends on its own; only the abort frees the panel.
    await sendButtonBack();
    expect(screen.getByText(/Talk to the Apple Intelligence model/)).toBeInTheDocument();
  });

  it('Clear during a non-streaming request does not bring the conversation back', async () => {
    let answer!: () => void;
    server.use(
      http.post(
        `${BASE}/v1/chat/completions`,
        () =>
          new Promise<Response>((resolve) => {
            answer = () =>
              resolve(
                HttpResponse.json({
                  choices: [{ message: { role: 'assistant', content: 'Late reply' }, finish_reason: 'stop' }],
                }),
              );
          }),
      ),
    );
    await renderChat();
    await userEvent.click(screen.getByLabelText(/Stream tokens/));
    await sendMessage('slow question');
    await waitFor(() => expect(answer).toBeDefined());
    await userEvent.click(screen.getByRole('button', { name: 'Clear conversation' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    answer();

    await sendButtonBack();
    expect(screen.queryByText('Late reply')).not.toBeInTheDocument();
    expect(screen.queryByText('slow question')).not.toBeInTheDocument();
    expect(screen.getByText(/Talk to the Apple Intelligence model/)).toBeInTheDocument();
  });
});

describe('ChatPanel context overflow', () => {
  const overflow = () =>
    HttpResponse.json(
      { error: { code: 'context_length_exceeded', message: 'Too long for the model.' } },
      { status: 400 },
    );
  const reply = (content: string) =>
    HttpResponse.json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });

  /** Eight prior messages: four user/assistant pairs. */
  function seedHistory() {
    const history = Array.from({ length: 8 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `old ${index}`,
    }));
    localStorage.setItem('sidecar.chat.history', JSON.stringify(history));
    localStorage.setItem('sidecar.chat.stream', 'false');
  }

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
  });

  it('retries with the oldest turns left out, notes it, and starts the next send from the size that fit', async () => {
    seedHistory();
    const sent: { role: string; content: string }[][] = [];
    server.use(
      http.post(`${BASE}/v1/chat/completions`, async ({ request }) => {
        const body = (await request.json()) as { messages: { role: string; content: string }[] };
        sent.push(body.messages);
        // Fits with at most two prior turns (plus the system prompt).
        return body.messages.filter((message) => message.role !== 'system').length > 3
          ? overflow()
          : reply(`reply ${sent.length}`);
      }),
    );
    await renderChat();
    await sendMessage('newest');

    expect(await screen.findByText(/reply/)).toBeInTheDocument();
    expect(screen.getByText("Earlier messages were left out to fit the model's memory.")).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // 8 prior turns, then 4, then 2; system prompt and newest message always kept.
    expect(sent.map((messages) => messages.length)).toEqual([10, 6, 4]);
    expect(sent[2][0].role).toBe('system');
    expect(sent[2].at(-1)).toEqual({ role: 'user', content: 'newest' });
    // The whole transcript stays on screen.
    expect(screen.getByText('old 0')).toBeInTheDocument();

    sent.length = 0;
    await sendMessage('again');
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    await sendButtonBack();
    // Starts from the 2 turns that fit plus the pair added since, not all 10.
    expect(sent[0].filter((message) => message.role !== 'system').length).toBe(5);
  });

  it('forgets the size that fit when the system prompt changes', async () => {
    seedHistory();
    const sent: { role: string }[][] = [];
    let limit = 3;
    server.use(
      http.post(`${BASE}/v1/chat/completions`, async ({ request }) => {
        const body = (await request.json()) as { messages: { role: string }[] };
        sent.push(body.messages);
        return body.messages.filter((message) => message.role !== 'system').length > limit
          ? overflow()
          : reply(`reply ${sent.length}`);
      }),
    );
    await renderChat();
    await sendMessage('newest');
    expect(await screen.findByText(/reply/)).toBeInTheDocument();

    // A shorter system prompt: everything fits again, so start from the full history.
    limit = 100;
    await userEvent.click(screen.getByText('System prompt'));
    const prompt = screen.getByRole('textbox', { name: '' });
    await userEvent.clear(prompt);
    await userEvent.type(prompt, 'Short.');
    sent.length = 0;
    await sendMessage('again');
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    await sendButtonBack();
    // 8 seeded + newest + its reply = 10 prior turns, plus 'again'.
    expect(sent[0].filter((message) => message.role !== 'system').length).toBe(11);
  });

  it('says so, with a Clear hint, when even the newest message alone does not fit', async () => {
    seedHistory();
    let calls = 0;
    server.use(
      http.post(`${BASE}/v1/chat/completions`, () => {
        calls += 1;
        return overflow();
      }),
    );
    await renderChat();
    await sendMessage('a very long message');

    expect(await screen.findByRole('alert')).toHaveTextContent(/doesn't fit .* Clear the conversation/);
    expect(calls).toBe(5);
    expect(screen.getByLabelText('Chat message')).toHaveValue('a very long message');
  });
});

describe('ChatPanel cancelling a non-streaming request', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
    localStorage.setItem('sidecar.chat.stream', 'false');
    // The phone never answers: only an abort can free the panel.
    server.use(http.post(`${BASE}/v1/chat/completions`, () => new Promise<Response>(() => {})));
  });

  it('Stop aborts it and frees the panel', async () => {
    await renderChat();
    await sendMessage('slow question');
    await userEvent.click(await screen.findByRole('button', { name: 'Stop' }));

    await sendButtonBack();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('Clear aborts it and frees the panel', async () => {
    await renderChat();
    await sendMessage('slow question');
    await screen.findByRole('button', { name: 'Stop' });
    await userEvent.click(screen.getByRole('button', { name: 'Clear conversation' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));

    await sendButtonBack();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    expect(screen.getByText(/Talk to the Apple Intelligence model/)).toBeInTheDocument();
  });
});

describe('ChatPanel saved history', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('sidecar.baseUrl', BASE);
    localStorage.setItem('sidecar.chat.stream', 'false');
  });

  it("drops saved turns with a role the phone rejects, so sends don't keep failing", async () => {
    localStorage.setItem(
      'sidecar.chat.history',
      JSON.stringify([
        { role: 'user', content: 'kept question' },
        { role: 'tool', content: 'tool output' },
        { role: 'assistant', content: 'kept answer' },
      ]),
    );
    const sent: { role: string }[][] = [];
    server.use(
      http.post(`${BASE}/v1/chat/completions`, async ({ request }) => {
        const body = (await request.json()) as { messages: { role: string }[] };
        sent.push(body.messages);
        return HttpResponse.json({
          choices: [{ message: { role: 'assistant', content: 'fine' }, finish_reason: 'stop' }],
        });
      }),
    );
    await renderChat();
    expect(screen.getByText('kept question')).toBeInTheDocument();
    expect(screen.queryByText('tool output')).not.toBeInTheDocument();

    await sendMessage('next');
    expect(await screen.findByText('fine')).toBeInTheDocument();
    expect(sent[0].map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user']);
  });
});
