# Sidecar ML — web console, examples & API docs

This repo is the client side for **Sidecar ML**, an iOS app that turns an
iPhone into a private, on-device ML server on the local network (OCR, vision,
speech, translation, NLP, sound/Shazam, image gen, and an OpenAI-compatible
`/v1/chat/completions`). This repo holds the web console, Python examples, and
the HTTP API reference. The phone speaks REST + SSE over `http://<phone-ip>:8080`.

> **This is a PUBLIC repo.** Its audience installs the app from the App Store.
> Never link or reference the private iOS app repository here (README, docs,
> code, or CLAUDE) — keep it App-Store-facing only.

## Layout

- `webapp/` — the React + Vite console. The npm project is here (repo root
  → `webapp/`); run all npm commands from this subdirectory, not the repo root.
- `examples/python/` — `httpx` client, typer CLI, FastAPI proxy, Bonjour
  discovery.
- `mcp/` — the MCP server, exposing every route as a tool for AI agents. Its own
  Python project root (own `pyproject.toml`, `.venv` and `pytest`), the same way
  `webapp/` is its own npm root — it does **not** share
  `examples/python/requirements.txt`.
- `docs/API.md` — API conventions + endpoint index; the per-area reference
  pages live in `docs/api/*.md`.

## Console (`webapp/`)

Stack: React 19, Vite 7, Tailwind 4, TypeScript ~5.8; tests via Vitest +
Testing Library + MSW.

```bash
cd webapp            # the npm project subdirectory
npm install
npm run dev          # http://localhost:5173
npm test             # Vitest (watch);  npm run test:run for CI
npm run build        # tsc -b + vite build + single-file dist/sidecar-ml-console.html
npm run release      # build, then publish the single file as a GitHub release asset

SIDECAR_URL=http://<phone-ip>:8080 npm run e2e   # Playwright, against a real phone
npm run e2e:preflight                            # reachability + capabilities only
npm run e2e:report                               # pass/skip/fail table
```

- **Serve over `http://localhost`.** An `https://` origin would block requests
  to the phone's `http://` address as mixed content. `localhost` is also a
  secure context, so `getUserMedia` (mic capture, encoded to WAV in-browser)
  works.
- **Panels.** One panel per capability, wired in `src/panels/registry.ts`.
  `PanelDef.capabilityId` is optional — non-capability panels (e.g. the API
  Reference) omit it. Panels grey out when the phone reports the capability
  unavailable, showing the phone's reason.
- **Live camera.** The Faces and Pose panels share
  `src/components/LiveCameraView.tsx`: webcam → JPEG frame → the existing
  one-shot vision endpoints, exactly one request in flight (drop-while-busy),
  newest detections drawn over the `<video>` preview via `drawLiveOverlay`
  in `src/utils/overlay.ts`. These use no streaming endpoint — they post
  stills in a loop — so the 6-way API-docs sync is not in play for them.
- **Live streaming.** The voice and face changers do have real streaming
  routes, and `src/api/liveStream.ts` is the only client for them.
  `LiveSocket` wraps the WebSocket ingest (`/v1/{voice,face}/stream`): binary
  frames carry media (PCM16 via `src/utils/pcm.ts`, or JPEG), text frames
  carry JSON control, so moving a slider retunes the effect **without**
  reconnecting — hence `parameters` is deliberately absent from those
  effects' dependency arrays. `streamUrl()` also serves the broadcast routes,
  which the phone renders into a bare `<img>`/`<audio>`. All four accept the
  token as `?token=` because a browser cannot set headers on a WebSocket
  handshake or an `<img src>`; that is the *only* place the console puts a
  token in a URL. Mic capture for streaming is `MicStreamer` in
  `src/utils/recorder.ts` — the chunk-emitting sibling of `MicRecorder`.
- **Camera capture.** Every `ImageDropzone` offers "take a photo" via
  `src/components/CameraCapture.tsx`. Camera plumbing (stream lifecycle,
  device picker, secure-context error) is shared with live mode through
  `src/utils/useCamera.ts`, and both auto-stop when their panel hides via
  `src/utils/useCloseWhenHidden.ts`. Photos are captured unmirrored even when
  the preview is mirrored (mirrored stills would break OCR text and hand
  chirality).
- **Single-file console.** `npm run build` also emits a self-contained
  `dist/sidecar-ml-console.html` (CSS, JS, favicon, and the mic worklet all
  inlined — the worklet via `?raw` + a Blob URL so it runs from `file://`).
  This file is **not committed**; distribution is the GitHub release asset
  only. The iOS app links the stable
  `releases/latest/download/sidecar-ml-console.html` URL, so after a console
  change lands on `main`, run `npm run release` to replace the asset.
- The phone's CORS policy is `*`, which accepts the `null` origin a
  `file://`-opened console sends.
- **End-to-end tests** live in `webapp/e2e/` and drive a real browser against a
  real phone; `webapp/e2e/RUNBOOK.md` is the operator's guide. Vitest must keep
  ignoring them — `vite.config.ts` sets `test.exclude` for `e2e/**`, because
  Vitest's default `**/*.spec.ts` glob would otherwise collect Playwright specs
  into jsdom. Fixtures are generated at run time (Chromium screenshots +
  the phone's own TTS); no media is committed.

## API docs stay in 6-way sync

When the server gains/changes an endpoint, update all six in lockstep:

1. `docs/API.md` + the per-area pages in `docs/api/`
2. the in-app API Reference — `webapp/src/docs/apiReference.ts` +
   `ApiDocsPanel.tsx`
3. the Python client — `examples/python/.../client.py` (one wrapper per route)
4. a matching `demo.py` command
5. the FastAPI proxy — `fastapi_proxy.py` (same `/v1` paths)
6. the MCP server — `mcp/src/sidecar_ml_mcp/tools/*.py` (one tool per route,
   plus its `ROUTES` entry)

Three tripwires guard this: `webapp/src/test/ApiDocsPanel.test.tsx` hardcodes
the route list and fails if `apiReference.ts` drifts,
`mcp/tests/test_route_coverage.py` does the same for the MCP tools, and
`mcp/tests/test_gating.py` pins the capability ids in `tests/fake_phone.py`
against the table in `docs/api/server.md`. A new capability means touching all
three.

The one standing exception is the four streaming routes: they get no MCP tool
(a minutes-long socket has no meaning in one tool call, and the phone allows
one session per modality), and no FastAPI proxy route for the two WebSockets.
Both exclusions are named and justified in code —
`STREAMING_NOT_EXPOSED` in the coverage test, and the `fastapi_proxy.py`
module docstring — rather than being silently skipped.

## Python examples (`examples/python/`)

- Python **3.10+**; code uses modern `X | None` unions (don't reintroduce
  `Optional[X]`). Venv convention: create `.venv` inside `examples/python/`
  (gitignored).
- CLI via **typer** (env vars `SIDECAR_URL` / `SIDECAR_TOKEN`), logging via
  **loguru** (data → stdout, logs → stderr; silence with
  `logger.disable("client")`). `python-multipart` is required for the proxy's
  upload routes.

## MCP server (`mcp/`)

FastMCP 3.x. One tool per route, tagged by area, with the phone's live
capabilities deciding which tools are advertised.

```bash
cd mcp               # its own project root
uv venv && uv pip install -e ".[dev]"
.venv/bin/pytest     # 231 tests, fully offline against tests/fake_phone.py
sidecar-ml-mcp                          # stdio
sidecar-ml-mcp --transport http --port 8765
```

- **Recorded phone responses.** `tests/fake_phone.py` serves the bodies in
  `tests/fixtures/phone_responses.json`, and `tests/test_docs_examples.py`
  fails when a `docs/api/*.md` example lacks a top-level key the phone returns.
  The owner refreshes the file once per release with
  `scripts/record_phone_responses.py --url http://PHONE:8080` (see
  `mcp/README.md`); agents and tests never run it against a phone.
- **The stdout rule inverts here.** On stdio transport stdout *is* the JSON-RPC
  channel, so loguru is pinned to stderr and `print()` is banned package-wide.
- Media arguments accept a path, an http(s) URL, or base64; content type is
  sniffed from magic bytes rather than trusted from the extension.
- `trust_env=False` on the phone client — an ambient `HTTP(S)_PROXY` must never
  intercept LAN traffic.
- Responses are summarised where the raw payload would flood an agent's context
  (embeddings, face landmarks, sound windows, TTS audio). Those defaults are
  load-bearing, not cosmetic; `mcp/tests/test_tools.py` pins them.

## Conventions

- **Every destructive action asks first** (owner, 2026-12-24): use `ClearButton` /
  `ConfirmButton` (`webapp/src/components/ConfirmButton.tsx`), never `window.confirm`,
  which freezes a streaming reply.
- **Branding is settled: "Sidecar ML" is final** — don't rebrand.
- Wire identifiers are frozen regardless of display naming: endpoint paths and
  the `sidecar.*` localStorage keys.
- **Security:** the phone is open on the LAN by default; enable the bearer
  token in the app and the console/examples all accept one. Everything is
  on-device except Shazam catalog matching, which calls Apple.
