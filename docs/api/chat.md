# Chat — OpenAI-compatible

Part of the [Sidecar ML HTTP API reference](../API.md).

Apple Intelligence's on-device foundation model (~3B parameters) behind the
OpenAI chat-completions surface, so any OpenAI SDK works as-is:

```python
from openai import OpenAI

llm = OpenAI(base_url="http://PHONE:8080/v1", api_key="unused")
reply = llm.chat.completions.create(
    model="apple-fm",
    messages=[{"role": "user", "content": "Two-line poem about lighthouses."}],
)
```

Requires an iPhone with Apple Intelligence enabled. Otherwise
`POST /v1/chat/completions` answers `503 capability_unavailable` and
`GET /v1/models` returns an empty list — the `reason` in
[`GET /v1/capabilities`](server.md#get-v1capabilities) says which of the two
it is (unsupported device vs. feature turned off vs. model still downloading).

### `GET /v1/models`

OpenAI-style model list. Contains exactly one model, `apple-fm`, when the LLM
is available; an empty `data` array otherwise (the endpoint itself always
answers `200`).

```bash
curl http://PHONE:8080/v1/models
```

```json
{ "data": [{ "created": 1767225600, "id": "apple-fm", "object": "model", "owned_by": "apple" }], "object": "list" }
```

**Python:** `phone.models()`

### `POST /v1/chat/completions`

One request shape covers plain completion, SSE streaming, and guided JSON
output.

| Body field | Type | Notes |
|---|---|---|
| `messages` | array, **required** | `{role, content}` items; roles `system` / `developer` (treated like `system`) / `user` / `assistant`, and the last message must be `user` and not blank (else `400`, also for a system message placed last); `content` is a string or OpenAI text-parts (`[{"type": "text", "text": "…"}]` — text parts only); a message without `content` (or `content: null`, as the OpenAI SDK sends on an assistant message with tool calls) → `400` |
| `temperature` | number | Sampling temperature, 0–2 (outside → `400`) |
| `max_tokens` | int | Response token cap, at least 1 (`max_completion_tokens` is also accepted and wins, and `max_tokens` is then ignored; 0 or less → `400`) |
| `stream` | bool | `true` → Server-Sent Events (below) |
| `stream_options` | object | `{"include_usage": true}` adds a last chunk with `usage` (below) |
| `response_format` | object | `{"type": "json_object"}` or `{"type": "json_schema", …}` (below); `{"type": "text"}` is the default; any other type → `400` |
| `model` | string | Accepted and ignored — there is only one model |
| `top_p`, `seed`, `presence_penalty`, `frequency_penalty`, `user` | — | Accepted and ignored: the on-device model has no such setting |
| `logprobs` | bool | `true` → `400`, not supported; `false` is fine |
| `tools`, `functions`, `stop`, `n` other than 1, `tool_choice` `"required"` or naming a function | — | Not supported by the on-device model: `400` rather than silently ignored. Empty values (`tools: []`, `stop: null`, `n: 1`) and `tool_choice` `"none"` / `"auto"` are fine |

```bash
curl http://PHONE:8080/v1/chat/completions -H 'Content-Type: application/json' -d '{
  "messages": [{"role": "user", "content": "Two-line poem about lighthouses."}]
}'
```

```json
{
  "choices": [
    {
      "finish_reason": "stop",
      "index": 0,
      "message": {
        "content": "Steadfast on the rock, it burns through fog and foam,\nA patient star that walks the sailors home.",
        "role": "assistant"
      }
    }
  ],
  "created": 1767225600,
  "id": "chatcmpl-4f0e2b6a9c8d4e21a7b3f9d0",
  "model": "apple-fm",
  "object": "chat.completion",
  "usage": { "completion_tokens": 24, "estimated": true, "prompt_tokens": 11, "total_tokens": 35 }
}
```

`usage` is estimated (characters ÷ 4, at least 1 for a non-empty reply) and flagged `"estimated": true`.
`finish_reason` is `"length"` when the answer used the whole `max_tokens`
budget, judged by the model's own token count; on iOS before 26.4, where that
count isn't available, it is always `"stop"`.

#### Streaming (SSE)

`"stream": true` switches the response to `text/event-stream` (chunked
transfer). Each frame is a `data: <json>` line carrying an OpenAI
`chat.completion.chunk`; the stream ends with `data: [DONE]`.

```bash
curl -N http://PHONE:8080/v1/chat/completions -H 'Content-Type: application/json' -d '{
  "messages": [{"role": "user", "content": "Count to three."}], "stream": true
}'
```

```
data: {"choices":[{"delta":{"content":"","role":"assistant"},"index":0}],"created":1767225600,"id":"chatcmpl-4f0e2b6a9c8d4e21a7b3f9d0","model":"apple-fm","object":"chat.completion.chunk"}

data: {"choices":[{"delta":{"content":"One, "},"index":0}], "…": "…"}

data: {"choices":[{"delta":{"content":"two, three."},"index":0}], "…": "…"}

data: {"choices":[{"delta":{},"finish_reason":"stop","index":0}], "…": "…"}

data: [DONE]
```

The first frame carries `role`, the middle frames carry `content` deltas, the
last frame carries `finish_reason` (`"stop"`, or `"length"` as above). With
`"stream_options": {"include_usage": true}` one more frame follows before
`[DONE]`, as in OpenAI's API: `"choices": []` and the estimated `usage`.
Deltas only ever append: if the model revises text it already streamed, the
revision is not resent, so the streamed text can differ slightly from a
non-streamed answer to the same request.

The phone answers once the first token is ready, so everything that fails
before any text exists — `429 busy`, `400 context_length_exceeded`,
`400 content_filter`, a failed generation — comes back as an ordinary HTTP
error with the JSON error body, exactly as without `stream`. OpenAI SDKs then
retry a 429 as usual. Only a failure after the first token can't change the
status any more: the next frame is then the standard error envelope
(`data: {"error": {…}}`) followed by `data: [DONE]` — watch for it before
assuming success.

#### Guided JSON output

- `{"type": "json_object"}` — asks the model for a single JSON object. Not
  schema-enforced (emulated with a prompt instruction).
- `{"type": "json_schema", "json_schema": {"name": "…", "schema": {…}}}` —
  **enforced** guided generation. Supported JSON-Schema subset: `object`
  (with `properties` / `required`), `string`, `number`, `integer`,
  `boolean`, string `enum`s, a string `const` (pydantic's `Literal["x"]`),
  and `array`; every schema needs a `type` (an object may imply it with
  `properties`). `description`s are passed to the model; `title`,
  `$schema` and `additionalProperties` are ignored. Unsupported constructs
  answer `400` naming the construct: `$ref` (pydantic nested models),
  `anyOf` / `oneOf` / `allOf` (e.g. `Optional[X]`), `not`, a non-string
  `const`, and a list of types such as `["string", "null"]`.

```bash
curl http://PHONE:8080/v1/chat/completions -H 'Content-Type: application/json' -d '{
  "messages": [{"role": "user", "content": "Name one lighthouse and its country."}],
  "response_format": {"type": "json_schema", "json_schema": {"name": "lighthouse", "schema": {
    "type": "object",
    "properties": {"name": {"type": "string"}, "country": {"type": "string"}},
    "required": ["name", "country"]
  }}}
}'
```

The assistant message `content` is then a JSON string conforming to the
schema, e.g. `"{\"country\": \"France\", \"name\": \"Phare de Cordouan\"}"`.
Streaming works with schemas too, but the JSON arrives as **one** delta when it is complete: the model's partial snapshots are each closed JSON, so they can't be sent as growing pieces.

#### Errors

| Status / `code` | Meaning |
|---|---|
| `400 context_length_exceeded` | Conversation exceeds the on-device model's context window (about 4k tokens on iOS 26; on iOS 27 `message` gives the size) |
| `400 content_filter` | The model's safety guardrails declined the request, or the model refused to answer it |
| `400 unsupported_language` | The model does not support the prompt's language |
| `400 bad_request` | Malformed messages, an option the model can't honour, or unsupported `json_schema` constructs |
| `429 busy` | The model is busy or rate-limiting — retry after the `Retry-After` seconds (5) |
| `503 capability_unavailable` | No usable Apple Intelligence on this device or its files are not ready yet (`message` says why) |

**Python:** `phone.chat("Prompt", system=None, max_tokens=None)` — a `str`
carrying `.finish_reason` and `.usage` ·
`for delta in phone.chat_stream("Prompt"): print(delta, end="")`
