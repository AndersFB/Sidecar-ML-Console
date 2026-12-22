# Sidecar ML — HTTP API reference

Sidecar ML turns an iPhone into a private machine-learning server for your
local network. Every endpoint runs fully on the device — the single exception
is `POST /v1/shazam/match`, which needs internet for catalog matching. Installing
a model also reaches Apple: a speech model (`download=true` on transcribe) and
a translation pair (downloaded in the app) come from Apple, while your audio and
text stay on the phone.

Base URL: `http://<phone-ip>:<port>` (the app shows the exact address; default
port 8080). The phone also advertises itself over Bonjour as
`_sidecarml._tcp` — see [`examples/python/discover.py`](../examples/python/discover.py).

The per-endpoint reference is split by area under [`docs/api/`](api/):

## All endpoints

| Endpoint | Purpose |
|---|---|
| [`GET /`](api/server.md#get--no-auth) | Service info (app, version) |
| [`GET /health`](api/server.md#get-health-no-auth) | Liveness probe with uptime |
| [`GET /v1/capabilities`](api/server.md#get-v1capabilities) | Live capability discovery — what *this* phone can do |
| [`GET /v1/models`](api/chat.md#get-v1models) | OpenAI model list |
| [`POST /v1/chat/completions`](api/chat.md#post-v1chatcompletions) | OpenAI-compatible chat (SSE streaming, JSON-schema output) |
| [`POST /v1/vision/ocr`](api/vision.md#post-v1visionocr) | Text recognition with per-line boxes |
| [`POST /v1/vision/barcodes`](api/vision.md#post-v1visionbarcodes) | QR / EAN / Code128 / … detection |
| [`POST /v1/vision/classify`](api/vision.md#post-v1visionclassify) | ~1000-class image classification |
| [`POST /v1/vision/feature-print`](api/vision.md#post-v1visionfeature-print) | Image embedding vector |
| [`POST /v1/vision/similarity`](api/vision.md#post-v1visionsimilarity) | Distance between two images |
| [`POST /v1/vision/subject-mask`](api/vision.md#post-v1visionsubject-mask) | Background removal (cutout or mask) |
| [`POST /v1/vision/person-segmentation`](api/vision.md#post-v1visionperson-segmentation) | Person mask |
| [`POST /v1/vision/faces`](api/vision.md#post-v1visionfaces) | Face boxes, head angles, landmarks |
| [`POST /v1/vision/body-pose`](api/vision.md#post-v1visionbody-pose) | Body skeleton joints |
| [`POST /v1/vision/hand-pose`](api/vision.md#post-v1visionhand-pose) | Hand joints with chirality |
| [`POST /v1/vision/document`](api/vision.md#post-v1visiondocument) | Document detection + perspective-corrected scan |
| [`GET /v1/face/presets`](api/effects.md#get-v1facepresets) | Face presets and style names |
| [`POST /v1/face/transform`](api/effects.md#post-v1facetransform) | Reshape / restyle the faces in a photo |
| [`GET /v1/face/stream`](api/effects.md#get-v1facestream) | *WebSocket* — send camera frames, get transformed frames |
| [`GET /v1/face/broadcast`](api/effects.md#get-v1facebroadcast) | MJPEG of the phone's own transformed camera |
| [`POST /v1/images/generations`](api/images.md#post-v1imagesgenerations) | Text-to-image (Image Playground) |
| [`POST /v1/images/stylize`](api/images.md#post-v1imagesstylize) | Restyle a photo of a person |
| [`GET /v1/images/styles`](api/images.md#get-v1imagesstyles) | Available generation styles |
| [`POST /v1/speech/speak`](api/speech.md#post-v1speechspeak) | Text-to-speech (WAV) |
| [`GET /v1/speech/voices`](api/speech.md#get-v1speechvoices) | Installed voices |
| [`POST /v1/speech/transcribe`](api/speech.md#post-v1speechtranscribe) | Speech-to-text with timed segments |
| [`GET /v1/speech/transcribe/locales`](api/speech.md#get-v1speechtranscribelocales) | Transcription languages |
| [`GET /v1/voice/presets`](api/effects.md#get-v1voicepresets) | Voice presets + distortion/reverb preset names |
| [`POST /v1/voice/transform`](api/effects.md#post-v1voicetransform) | Voice changer over a clip |
| [`POST /v1/voice/analyze`](api/effects.md#post-v1voiceanalyze) | Acoustic profile of a voice |
| [`POST /v1/voice/respeak`](api/effects.md#post-v1voicerespeak) | Re-speak a clip through a system voice |
| [`GET /v1/voice/stream`](api/effects.md#get-v1voicestream) | *WebSocket* — send mic audio, get transformed audio |
| [`GET /v1/voice/broadcast`](api/effects.md#get-v1voicebroadcast) | Streaming WAV of the phone's own transformed mic |
| [`GET /v1/translation/languages`](api/translation.md#get-v1translationlanguages) | Translation languages + pair status |
| [`POST /v1/translation/translate`](api/translation.md#post-v1translationtranslate) | Offline translation |
| [`POST /v1/nlp/analyze`](api/nlp.md#post-v1nlpanalyze) | Language, sentiment, entities, tokens |
| [`POST /v1/nlp/embed`](api/nlp.md#post-v1nlpembed) | Sentence embeddings |
| [`POST /v1/nlp/similarity`](api/nlp.md#post-v1nlpsimilarity) | Semantic text distance |
| [`POST /v1/sound/classify`](api/audio.md#post-v1soundclassify) | ~300-class sound events over time |
| [`GET /v1/sound/labels`](api/audio.md#get-v1soundlabels) | Sound class labels |
| [`POST /v1/shazam/match`](api/audio.md#post-v1shazammatch) | Song identification *(needs internet)* |

## Conventions

### Authentication

Auth is off by default. When a bearer token is set in the app, every request
except `GET` (or `HEAD`) of `/` and `/health` requires the header below. The four streaming
routes also take the token as `?token=` instead, because a browser, `<img>` or
media player can't set a header there (see Streaming):

```
Authorization: Bearer <token>
```

The scheme is case-insensitive (`bearer` works too) and surrounding spaces in
the token are ignored.

Anything else answers `401` with a bearer challenge header and the usual
error body:

```
WWW-Authenticate: Bearer realm="Sidecar ML"
```

```json
{ "error": { "code": "unauthorized", "message": "Missing or invalid bearer token.", "type": "authentication_error" } }
```

An empty token in the app counts as no token: auth stays off, and the app's
Settings and dashboard show the no-token warning.

### Sending data

- **JSON bodies** use `Content-Type: application/json` and `snake_case` keys.
  Malformed bodies answer `400` with a pointer to the problem, e.g.
  `Invalid JSON body: missing key 'target'`.
- **Binary inputs** (images, audio) are accepted two ways — there is no
  multipart:
  1. The raw bytes as the request body (`Content-Type: image/jpeg`,
     `audio/wav`, `application/octet-stream`, …). Images are recognised from
     their bytes, so their content type doesn't matter.
  2. A JSON body carrying the bytes in base64: `{"image_base64": "…"}` /
     `{"audio_base64": "…"}`. A `data:…;base64,` prefix (a data URL) is
     accepted and stripped; an empty string is a `400`.
- **Image formats:** PNG, JPEG, HEIC, GIF, TIFF, WebP. EXIF orientation is
  applied server-side, so returned coordinates always refer to the upright
  image.
- **Audio containers:** WAV, M4A/AAC, MP3, AIFF, CAF, FLAC. Browser-recorded
  webm/opus is **not** decodable — record to WAV (the web console does).
- **Query parameters:** booleans accept `1/true/yes` and `0/false/no`. The
  vision endpoints answer `400` for an unknown option value, a malformed
  number or one outside its range (the message lists what is allowed); the
  other endpoints answer `400` for a value that is not a number or not a
  boolean, and clamp an out-of-range number.
- **Connection limits:** checked before anything else, the token included.
  A request line over 8 KB answers `414 uri_too_long`; a header line over
  8 KB, more than 100 headers or a head over 64 KB answers
  `431 headers_too_large`; the head must arrive within 10 seconds (also how
  long an idle kept-alive connection stays open), or the connection is closed.
  The phone keeps at most 64 connections open; one more gets
  `503 too_many_connections` with `Retry-After`. These answers close the
  connection (`Connection: close`).
- **Limits:** request bodies are capped at 50 MB (`413 payload_too_large`).
  Base64 in a JSON body adds a third, so a file sent that way tops out near
  37 MB; send larger files as raw bytes. Images analyzed at full
  resolution are capped at 100 megapixels (`413 image_too_large`, checked
  before decoding), and at 50 megapixels on
  the routes that render a full-size result image (`/v1/face/transform`,
  `/v1/vision/subject-mask`, `/v1/vision/document` with `correct=true`), so a
  48 MP phone photo (8064×6048) still fits; a request whose
  response hasn't started within 120 s, including the upload, gets
  `504 timeout`. `POST /v1/nlp/embed` takes at most 256 texts and 100 000
  characters in total per request, and `/v1/nlp/embed` and
  `/v1/nlp/similarity` at most 10 000 characters per text;
  `POST /v1/translation/translate` takes at most 100 texts, 10 000 characters
  per text and 100 000 in total
  (`400 bad_request` above any of these). `n` on the image routes must be 1–4
  (`400` otherwise). Streams (chat SSE, the broadcasts,
  WebSockets) start at once and are not cut off.

### Receiving data

- Responses are JSON (`application/json; charset=utf-8`) with `snake_case`
  keys in deterministic (sorted) order.
- **Optional fields are omitted, not `null`:** when a value is absent (no
  `reason`, no `sentiment` score, no barcode `payload`, …) the key is left
  out of the response entirely. Treat a missing key as "no value".
- **Binary outputs** (masks, corrected scans, synthesized speech) default to a
  JSON envelope carrying base64 plus metadata:

  ```json
  { "content_type": "image/png", "data_base64": "…", "height": 600, "width": 800 }
  ```

  Send an `Accept` header naming the concrete content type
  (`Accept: image/png`, `audio/wav`, `image/jpeg`) to get the raw bytes with
  that `Content-Type` instead. When the operation cannot produce the binary
  (e.g. no document detected), the response is JSON regardless of `Accept` —
  raw-mode clients should check the response `Content-Type`.
- **Coordinates** are pixels with the origin at the image's top-left corner,
  rounded to one decimal. Image endpoints echo `image: {width, height}` for
  the analyzed image.

### Errors

Every error is the same JSON envelope with a meaningful HTTP status:

```json
{ "error": { "code": "capability_unavailable", "message": "This device does not support Apple Intelligence.", "type": "service_unavailable_error" } }
```

| Status | `code` | When |
|---|---|---|
| 400 | `bad_request` | Malformed input: body, query values, undecodable image/audio, or a request line or target the server cannot parse (that one closes the connection) |
| 400 | `context_length_exceeded` · `content_filter` · `unsupported_language` | Chat-specific rejections |
| 401 | `unauthorized` | Missing or wrong bearer token. Sends `WWW-Authenticate: Bearer realm="Sidecar ML"` |
| 403 | `forbidden` | Switched off on the phone — the camera/microphone broadcasts until Settings → Allow broadcasts is on |
| 404 | `not_found` | Unknown path |
| 405 | `method_not_allowed` | A known path with the wrong method. Sends `Allow` with the path's methods, e.g. `Allow: POST, OPTIONS`. Auth runs first, so without a valid token it is a 401. `HEAD` works on every `GET` endpoint (same status and headers, no body) except the four live streams, which answer it with this 405 |
| 408 | `request_timeout` | An upload over 1 MB (or a chunked one) stopped sending bytes for 15 s; send it again |
| 413 | `payload_too_large` · `image_too_large` | Body exceeds 50 MB · image over 100 megapixels (50 on routes that render a full-size result) |
| 414 | `uri_too_long` | Request line over 8 KB. Closes the connection |
| 431 | `headers_too_large` | A header line over 8 KB, more than 100 headers, or a head over 64 KB. Closes the connection |
| 429 | `busy` | The model is busy with other requests (a request waits up to 10 s for its turn), the on-device model is rate-limiting, or a live broadcast slot is taken. Sends `Retry-After: 5` (seconds). A broadcast also answers `busy` while a screen in the app is using the camera or microphone; retrying won't help until it is closed |
| 500 | `internal_error` | Unexpected failure |
| 501 | `not_implemented` | e.g. no embedding model for a language |
| 503 | `capability_unavailable` | The capability can't run on this device — `message` says why |
| 503 | `too_many_connections` | The phone already has 64 connections open. Sends `Retry-After: 5`; closes the connection |
| 504 | `timeout` | The response didn't start within 120 s, including the upload; the phone stopped the work — try a smaller input |

`type` mirrors OpenAI's error families (`invalid_request_error`,
`authentication_error`, `permission_error`, `rate_limit_error`,
`service_unavailable_error`, `api_error`) so OpenAI SDK clients surface errors sensibly.

`503 capability_unavailable` is the one to design for: not every phone has
Apple Intelligence, downloaded translation pairs, or installed speech models.
Query [`GET /v1/capabilities`](api/server.md#get-v1capabilities) up front and
show the `reason` the phone reports.

### Concurrency

Heavy models process a bounded number of requests at a time (vision — every
`/v1/vision/*` route and `/v1/face/transform` — shares two slots; chat, speech,
sound, Shazam and image generation one each).
An extra request waits up to 10 seconds for its turn, then gets `429 busy`
with `Retry-After: 5` — wait that many seconds before retrying. A request that has its turn can still take long — set
client timeouts above 120 s, so the phone's `504 timeout` reaches you
instead of a client-side timeout. Chat can additionally answer `429 busy` when the
on-device model rate-limits itself.

For continuous use — streaming camera frames to a vision endpoint — don't
queue: keep one request in flight per client and drop stale frames. See
[Live video](api/vision.md#live-video).

### Streaming

The voice and face effects add four long-lived routes that don't follow the
one-request-one-response shape above. Full detail in
[`docs/api/effects.md`](api/effects.md#streaming).

**Ingest — WebSocket.** `GET /v1/voice/stream` and `GET /v1/face/stream`
upgrade to a WebSocket. The frame type splits the protocol:

- **binary** frames carry media — raw 16-bit little-endian mono PCM for voice
  (no WAV header per chunk), JPEG for face — in both directions;
- **text** frames carry JSON control, so a client retunes the effect
  mid-stream without interrupting the media.

```json
{ "type": "format",     "sample_rate": 48000 }   // voice, before the first audio frame; 8000–96000
{ "type": "parameters", "parameters": { "pitch_cents": -800 } }
```

On both streams a `parameters` message changes only the fields it sends: a
missing key keeps its current value and `null` resets one to neutral.

The server answers with text status frames — `{"type":"ready","session":"…"}`
once the slot is claimed, `{"type":"error","message":"…"}` for anything else.
A socket has no status code once it is open, so errors travel as messages; a
malformed control frame is reported and the connection **stays open**.

**Broadcast — chunked HTTP.** `GET /v1/face/broadcast` serves MJPEG
(`multipart/x-mixed-replace`, so a bare `<img src>` renders it) and
`GET /v1/voice/broadcast` serves a streaming WAV. Both carry the phone's *own*
camera/mic, already transformed, and take the same `?preset=` and per-field
query overrides as their one-shot counterparts. Both answer `403 forbidden`
until the phone's owner turns on Settings → Allow broadcasts (off by default),
and `503` when the app isn't supplying capture. A viewer that reads slower than
the phone produces gets skipped data rather than a growing delay: at most 8
MJPEG frames or 64 audio chunks (about 3 s) wait for it, and newer ones are
dropped until it catches up.

**Admission.** One slot per modality, and a voice stream never blocks a face
stream. A second WebSocket client gets an `{"type":"error"}` frame and the
socket closes; a second broadcast client gets `429 busy` (with `Retry-After`). A session that
sends nothing for **30 seconds** is assumed dead and closed; sending anything
at all resets the clock. Streams are admitted separately from the ordinary
endpoint limiters, so a minutes-long stream never stalls the one-shot routes.

**Frame limits.** A message from the client (one frame, or all fragments of
one message) may be at most 8 MB; a larger one closes the socket with code
`1009` (Message Too Big) before its payload is read. Client frames must be
masked, as RFC 6455 requires (every browser and WebSocket library does);
an unmasked frame closes the socket with `1002` (Protocol Error).

**Auth.** When a bearer token is set, these four routes *also* accept
`?token=<token>`, because a browser can set an `Authorization` header on
neither a WebSocket handshake nor an `<img src>`. The fallback is scoped to
exactly these paths; every other endpoint stays header-only. A query token is
the weaker option — it survives in shell history and referrers — though it is
kept out of the phone's request log.

### CORS

Fully open: `Access-Control-Allow-Origin: *`, including Chrome's Private
Network Access preflight (`Access-Control-Allow-Private-Network: true`).
A preflight's `Access-Control-Allow-Methods` lists the methods the requested
path takes plus `OPTIONS` (`POST, OPTIONS` for `/v1/vision/ocr`,
`GET, HEAD, OPTIONS` for `/v1/capabilities`, the same
list a 405 sends as `Allow`); a path the phone does not serve gets
`GET, POST, OPTIONS`. Preflights need no token.
Browser apps served from `http://localhost` (a secure context) can call the
phone directly — that is how the web console works.

## Clients

- **Python:** [`examples/python/client.py`](../examples/python/client.py)
  wraps every endpoint — `phone = SidecarClient("http://<phone-ip>:8080")`.
  The **Python** one-liners in the per-area pages refer to it. `demo.py` is
  the matching CLI; `fastapi_proxy.py` re-exposes the whole API behind a
  Swagger UI.
- **OpenAI SDKs:** point `base_url` at `http://<phone-ip>:8080/v1` with any
  `api_key` — see [Chat](api/chat.md).
- **MCP:** [`mcp/`](../mcp/) exposes every one-shot route as a tool (not the
  live streams) for AI agents over
  stdio or HTTP, with Bonjour discovery and capability gating.
- **Web console:** the in-app API Reference panel documents the same routes
  interactively, with examples pre-filled for your phone's address.
