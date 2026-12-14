import { describe, expect, it } from 'vitest';
import { parseSSEStream } from '../api/sse';

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<string[]> {
  const out: string[] = [];
  for await (const data of parseSSEStream(stream)) {
    out.push(data);
  }
  return out;
}

describe('parseSSEStream', () => {
  it('parses whole frames', async () => {
    const events = await collect(streamOf('data: {"a":1}\n\ndata: [DONE]\n\n'));
    expect(events).toEqual(['{"a":1}', '[DONE]']);
  });

  it('handles frames split across network chunks', async () => {
    const events = await collect(
      streamOf('data: {"content":"hel', 'lo"}\n\nda', 'ta: {"content":"world"}\n\n'),
    );
    expect(events).toEqual(['{"content":"hello"}', '{"content":"world"}']);
  });

  it('handles multiple frames in one chunk', async () => {
    const events = await collect(streamOf('data: 1\n\ndata: 2\n\ndata: 3\n\n'));
    expect(events).toEqual(['1', '2', '3']);
  });

  it('tolerates data: without trailing space', async () => {
    const events = await collect(streamOf('data:{"x":1}\n\n'));
    expect(events).toEqual(['{"x":1}']);
  });

  it('handles CRLF line endings', async () => {
    const events = await collect(streamOf('data: 1\r\n\r\ndata: 2\r\n\r\n'));
    expect(events).toEqual(['1', '2']);
  });

  it('handles a CRLF split across network chunks', async () => {
    const events = await collect(streamOf('data: 1\r', '\n\r\ndata: 2\r\n\r\n'));
    expect(events).toEqual(['1', '2']);
  });

  it('handles CR-only line endings', async () => {
    const events = await collect(streamOf('data: 1\r\rdata: 2\r\r'));
    expect(events).toEqual(['1', '2']);
  });

  it('handles mixed line endings in one stream', async () => {
    const events = await collect(streamOf('data: 1\r\n\r\ndata: 2\n\n'));
    expect(events).toEqual(['1', '2']);
  });
});

describe('parseSSEStream (eleventh pass)', () => {
  it('joins the data lines of one event with a newline, as the spec says', async () => {
    const events = await collect(streamOf('data: a\ndata: b\n\ndata: c\n\n'));
    expect(events).toEqual(['a\nb', 'c']);
  });

  it('cancels the body when the caller stops early, so the connection closes', async () => {
    let cancelled = false;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      },
      cancel() {
        cancelled = true;
      },
    });
    for await (const data of parseSSEStream(stream)) {
      if (data === '[DONE]') break;
    }
    expect(cancelled).toBe(true);
  });
});
