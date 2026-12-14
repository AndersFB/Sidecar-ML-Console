# Sidecar ML — MCP server

Exposes a [Sidecar ML](../README.md) iPhone's on-device ML API to any MCP-capable
agent: OCR, image classification, barcodes, faces, body/hand pose, document
scanning, background removal, speech-to-text, text-to-speech, offline
translation, NLP, sound classification, song ID, image generation, and voice
and face effects.

Every capability runs on the phone. The one exception is `identify_song`, which
sends an audio fingerprint to Apple for catalog matching.

## The network constraint

The phone serves on a **LAN address** (`http://<phone-ip>:8080`). This MCP server
must run somewhere that can reach it — your laptop, a box on the same Wi-Fi, or
via a tunnel. A cloud-hosted agent cannot reach a private address directly.

```
agent ──MCP──> sidecar-ml-mcp ──HTTP──> iPhone
               (must be on the phone's network)
```

## Install

```bash
cd mcp
uv venv && uv pip install -e .
source .venv/bin/activate   # or prefix the commands below with `uv run`
```

Or run it without installing:

```bash
uvx --from /path/to/Sidecar-ML-Console/mcp sidecar-ml-mcp
```

## Run

```bash
# stdio — for an agent that spawns the server as a subprocess
sidecar-ml-mcp

# http — for an agent that connects over the network
sidecar-ml-mcp --transport http --port 8765     # → http://127.0.0.1:8765/mcp
```

| Option | Env | Default | Meaning |
|---|---|---|---|
| `--base-url` | `SIDECAR_URL` | `http://127.0.0.1:8080` | The phone's address |
| `--token` | `SIDECAR_TOKEN` | — | Bearer token, if enabled in the app |
| `--timeout` | `SIDECAR_TIMEOUT` | `180` | Per-request timeout (seconds) |
| `--transport` | — | `stdio` | `stdio` or `http` |
| `--host` / `--port` | — | `127.0.0.1` / `8765` | http bind address |
| `--include-tags` | — | — | Only these groups, e.g. `vision,speech` |
| `--exclude-tags` | — | — | Hide these groups |
| `--log-level` | — | `INFO` | Log level (stderr only) |

You do not have to know the phone's address up front — start the server, then
have the agent call `sidecar_discover` (Bonjour) and `sidecar_connect`.

## Client configuration

**Claude Code** (stdio):

```bash
claude mcp add sidecar-ml --env SIDECAR_URL=http://192.168.1.20:8080 \
  -- uvx --from /path/to/Sidecar-ML-Console/mcp sidecar-ml-mcp
```

**Claude Desktop and other stdio clients** (`claude_desktop_config.json` or
the client's own `mcpServers` file). A desktop app does not start with your
shell's `PATH`, so give the full path to the command, e.g. `.venv/bin/sidecar-ml-mcp`
inside this folder, or the full path to `uvx`:

```json
{
  "mcpServers": {
    "sidecar-ml": {
      "command": "/full/path/to/uvx",
      "args": ["--from", "/path/to/Sidecar-ML-Console/mcp", "sidecar-ml-mcp"],
      "env": { "SIDECAR_URL": "http://192.168.1.20:8080" }
    }
  }
}
```

**http** (start the server with `--transport http` first). Claude Code:

```bash
claude mcp add --transport http sidecar-ml http://127.0.0.1:8765/mcp
```

or in a `.mcp.json`:

```json
{
  "mcpServers": {
    "sidecar-ml": { "type": "http", "url": "http://127.0.0.1:8765/mcp" }
  }
}
```

Claude Desktop's config file is for stdio servers; for http, use its Connectors
settings or a remote-MCP bridge, or just the stdio entry above.

> The http transport has **no authentication of its own**. Anyone who can reach
> it can use the phone through it, read local files (a file path passed as an
> image or audio argument), write files (`save_path`) and point it at another
> phone (`sidecar_connect`). Keep it bound to localhost (the default), or put an
> authenticating reverse proxy in front of it.

`sidecar_connect` checks the address and token on the phone (it must answer
`/v1/capabilities`) before switching, and keeps the current phone if they
don't work. A token passed to it replaces
`SIDECAR_TOKEN`; leave it out only for a phone without one.

## Tools

Start with `sidecar_status`. Tools are tagged so `--include-tags` /
`--exclude-tags` can trim the surface.

| Tag | Tools |
|---|---|
| `connection` | `sidecar_status`, `sidecar_discover`, `sidecar_connect`, `sidecar_capabilities` |
| `vision` | `ocr_image`, `read_barcodes`, `classify_image`, `image_embedding`, `compare_images`, `remove_background`, `segment_person`, `detect_faces`, `detect_body_pose`, `detect_hand_pose`, `scan_document` |
| `speech` | `speak_text`, `list_voices`, `transcribe_audio`, `list_transcribe_locales` |
| `text` | `analyze_text`, `embed_text`, `compare_texts`, `translate_text`, `list_translation_languages` |
| `audio` | `classify_sound`, `list_sound_labels`, `identify_song` |
| `image-gen` | `generate_image`, `stylize_photo`, `list_image_styles` |
| `voice-fx` | `list_voice_presets`, `transform_voice`, `analyze_voice`, `respeak_audio` |
| `face-fx` | `list_face_presets`, `transform_face` |
| `chat` | `phone_chat`, `list_models` |

### Media arguments

Every image and audio argument accepts **any** of:

- a local file path — `/Users/me/receipt.jpg`
- an `http(s)` URL — `https://example.com/receipt.jpg`
- base64 data, with or without a `data:` prefix

Content type is detected from the file's magic bytes, so extensions don't have to
be right. Images: PNG, JPEG, HEIC, GIF, TIFF, WebP. Audio: WAV, M4A/AAC, MP3,
AIFF, CAF, FLAC — WebM/Opus is rejected, because the phone cannot decode it.

Tools that produce images (`generate_image`, `stylize_photo`,
`remove_background`, `segment_person`, `scan_document`, `transform_face`) return
native MCP image content, so the agent can see the result. Tools that produce
audio (`speak_text`, `transform_voice`, `respeak_audio`) write a WAV file and
return its path; `speak_text` also inlines the audio with `return_audio=true`.
An optional `save_path` picks where the file goes.

### Capability gating

Not every iPhone can do everything — Apple Intelligence, downloaded translation
pairs and installed speech models all vary by device. On startup and on every
`sidecar_connect`, the server reads `GET /v1/capabilities` and **hides the tools
the phone cannot run**, so the agent is never offered a dead end. If a host
caches the tool list, each tool independently re-checks and fails with the
phone's own explanation.

The server starts fine with no phone reachable — `sidecar_discover` and
`sidecar_connect` stay available so the agent can go find one.

## Notes

- `phone_chat` runs Apple Intelligence's ~3B on-device model. It is much weaker
  than a frontier model — reach for it when the point is that generation stays on
  the device, not for general reasoning.
- Responses are summarised where the raw payload would be enormous: embeddings
  return a preview (use `save_path` for the full vector), OCR returns text unless
  you ask for `include_lines`, faces omit landmarks unless you ask.
- Chat streaming is not exposed — an MCP tool result is a single payload.
- When the phone answers `429 busy`, the server waits its `Retry-After` (5 s if
  missing, at most 10 s) and resends once. A second busy reaches the agent as
  an error that says to retry in about 5 s.

## Tests

```bash
uv pip install -e ".[dev]" && .venv/bin/pytest
```

The suite runs fully offline against a mocked phone whose bodies come from
`tests/fixtures/phone_responses.json` (see below).

## Recording phone responses (once per release)

The fake phone and a docs test read `tests/fixtures/phone_responses.json`: the
real phone's response to each route the fake serves. The file in the repo
starts as a seed copied from the fake (`"source": "seed from fake_phone …"`);
replace it with a real recording once per app release. Tests never run the
recorder.

```bash
cd mcp
.venv/bin/python scripts/record_phone_responses.py --dry-run          # the plan, no network
SIDECAR_TOKEN=<token> .venv/bin/python scripts/record_phone_responses.py --url http://PHONE:8080
PYTHONPATH=src .venv/bin/pytest -q                                    # fake + docs vs. the recording
git diff tests/fixtures/phone_responses.json                          # review before committing
```

- Leave `SIDECAR_TOKEN` out if the token is off in the app; `--token` works too.
  The token is sent as a bearer header and never written to the file.
- Keep the app in the foreground with Wi-Fi on. The run takes a minute or two
  (image generation is the slow one).
- Only read-only and one-shot requests are made, with tiny built-in inputs (a
  gradient PNG, the phone's own text-to-speech clip, one sentence). Nothing
  starts a stream, a broadcast, the camera or the microphone, and Song ID is
  skipped because it sends audio to Apple; `--dry-run` lists all of it.
- Before writing, base64 payloads become `<base64 omitted: N chars>`; IPv4
  (real octets only, never under a `*version*` key) and IPv6 addresses (with
  any `%zone`) become `<ip>`; host names under `.local`, `.lan`, `.home`,
  `.internal`, `.fritz.box` or `.home.arpa`, and the `--url` host itself,
  become `<host>`; device names (`Robin Lee's iPhone`, `Annes-iPhone`,
  `iPhone-Robin`, …) become `<device>`; and keys such as `device_name`,
  `hostname`, `ip` or `token` keep their name but get the value `<redacted>`.
  Pass the phone's IP address as `--url`: a plain host name (`http://phone:8080`)
  would also be blanked wherever that word appears in a response.
- The recorder writes nothing, and exits non-zero, when `GET /health` and
  `GET /` both fail (wrong address or token), or when an address, a home-network
  host name, a device name, the `--url` host or the token is still found
  anywhere in the output. It then prints what it found.
- A route the phone refuses (e.g. `503` when Apple Intelligence is off) keeps
  its previous entry, or is skipped if it has none, so the file only holds
  successful answers. Routes the recorder never calls keep their entries; the
  file's `source` then reads `mixed`.
- If `test_docs_examples.py` fails afterwards, the phone returns a key the docs
  example does not show: update `docs/api/*.md` (and the rest of the 6-way sync
  in the repo's `CLAUDE.md`). If a tool test fails, the fake's `PINNED` fields in
  `tests/fake_phone.py` hold the input-dependent values the tests rely on.
