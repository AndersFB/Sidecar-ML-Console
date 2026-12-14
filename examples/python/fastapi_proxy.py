"""A FastAPI mirror of the complete Sidecar ML API — your iPhone behind FastAPI.

Every phone endpoint is re-exposed under the same path with typed request
bodies and file uploads, so http://127.0.0.1:8000/docs gives you an
interactive Swagger UI for the whole phone API. Binary results (speech,
masks) are returned as real image/audio responses instead of base64
envelopes, and chat streaming is passed through as Server-Sent Events. The two
broadcast routes are relayed chunk-for-chunk, so
`http://127.0.0.1:8000/v1/face/broadcast` plays in an `<img>` exactly like the
phone's own URL.

The one deliberate gap: `GET /v1/voice/stream` and `GET /v1/face/stream` are
WebSockets, and proxying them means pumping frames in both directions plus a
client WebSocket dependency for no gain — a browser can already open them
directly, and the phone accepts `?token=` there precisely so it can. Point
clients at the phone for those two.

Run:
    SIDECAR_URL=http://<phone-ip>:8080 uvicorn fastapi_proxy:app --reload

Then:
    open http://127.0.0.1:8000/docs
    curl -F "file=@receipt.jpg" http://127.0.0.1:8000/v1/vision/ocr
    curl -X POST http://127.0.0.1:8000/v1/chat/completions \
         -H 'Content-Type: application/json' \
         -d '{"messages": [{"role": "user", "content": "What is OCR?"}]}'

Set SIDECAR_TOKEN as well if auth is enabled in the app.
"""

from __future__ import annotations

import base64
import json
import os
from contextlib import asynccontextmanager
from typing import Any, Literal

import httpx
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import Response, StreamingResponse
from loguru import logger
from pydantic import BaseModel, ConfigDict

SIDECAR_URL = os.environ.get("SIDECAR_URL", "http://127.0.0.1:8080")
SIDECAR_TOKEN = os.environ.get("SIDECAR_TOKEN")

phone: httpx.AsyncClient = None  # type: ignore[assignment] — created in lifespan


@asynccontextmanager
async def lifespan(_: FastAPI):
    global phone
    headers = {"Authorization": f"Bearer {SIDECAR_TOKEN}"} if SIDECAR_TOKEN else {}
    # Above the phone's 120 s request timeout, so its JSON 504 comes through.
    # Connecting gives up after 10 s, so an unreachable phone fails fast.
    phone = httpx.AsyncClient(
        base_url=SIDECAR_URL, headers=headers, timeout=httpx.Timeout(180, connect=10)
    )
    logger.info(f"proxying every endpoint to {SIDECAR_URL} — Swagger UI at /docs")
    yield
    await phone.aclose()


app = FastAPI(
    title="Sidecar ML proxy",
    description="The full on-device ML API of a Sidecar ML iPhone, mirrored "
    "through FastAPI. Try any endpoint right here in the Swagger UI.",
    lifespan=lifespan,
)


# ------------------------------------------------------------------ helpers


def _params(**kwargs: Any) -> dict:
    """Query params with unset options dropped."""
    return {key: value for key, value in kwargs.items() if value is not None}


# Error headers that tell the caller what to do next: when to retry a `busy`
# 429, which auth scheme a 401 wants, which methods a 405 route accepts.
RELAYED_ERROR_HEADERS = ("Retry-After", "WWW-Authenticate", "Allow")


class PhoneError(Exception):
    """The phone answered an error; relayed to the caller with its status, body,
    content type and the `RELAYED_ERROR_HEADERS` it set."""

    def __init__(self, response: httpx.Response) -> None:
        self.status_code = response.status_code
        self.body = response.content
        self.media_type = response.headers.get("content-type", "application/json")
        self.headers = {
            name: response.headers[name]
            for name in RELAYED_ERROR_HEADERS
            if name in response.headers
        }


@app.exception_handler(httpx.TransportError)
async def _phone_unreachable(_: Request, exc: httpx.TransportError) -> Response:
    # The phone didn't answer (off the network, asleep, wrong address) or took
    # longer than the proxy waits: an OpenAI-shaped 502/504, not a bare 500.
    timed_out = isinstance(exc, httpx.TimeoutException)
    status = 504 if timed_out else 502
    message = "The phone took too long to answer" if timed_out else f"Could not reach the phone: {exc}"
    return Response(
        content=json.dumps({"error": {
            "code": "upstream_timeout" if timed_out else "upstream_unreachable",
            "message": message,
            "type": "timeout_error" if timed_out else "service_unavailable_error",
        }}),
        status_code=status,
        media_type="application/json",
    )


@app.exception_handler(RequestValidationError)
async def _bad_request(_: Request, exc: RequestValidationError) -> Response:
    # FastAPI's own check answered 422 `{"detail": [...]}`; clients of the
    # phone expect its 400 `bad_request` envelope, path written as the phone
    # writes it ('messages.0.role').
    errors = exc.errors()
    first = errors[0] if errors else {}
    where = ("body", "query", "form", "path", "header", "cookie")
    path = ".".join(str(part) for part in first.get("loc", ()) if part not in where)
    reason = first.get("msg", "invalid request")
    message = f"Invalid request: {reason} at '{path}'" if path else f"Invalid request: {reason}"
    return Response(
        content=json.dumps({"error": {
            "code": "bad_request", "message": message, "type": "invalid_request_error"}}),
        status_code=400,
        media_type="application/json",
    )


@app.exception_handler(PhoneError)
async def _relay_phone_error(_: Request, exc: PhoneError) -> Response:
    # The phone's own OpenAI-shaped `{"error": {...}}` body and status, as-is,
    # plus the headers a client acts on (Retry-After, WWW-Authenticate, Allow).
    return Response(
        content=exc.body,
        status_code=exc.status_code,
        media_type=exc.media_type,
        headers=exc.headers,
    )


def _fail(response: httpx.Response) -> None:
    """Log the phone's error, then relay its status, body and the
    `RELAYED_ERROR_HEADERS` it set.

    The response body must already be read (call `aread()` on streams first).
    """
    try:
        detail = response.json()["error"]["message"]
    except Exception:  # noqa: BLE001 — non-JSON error body
        detail = response.text
    logger.warning(f"phone answered {response.status_code} for {response.request.url.path}: {detail}")
    raise PhoneError(response)


async def _get(path: str, params: dict | None = None) -> Any:
    response = await phone.get(path, params=params or {})
    if response.is_error:
        _fail(response)
    return response.json()


async def _post_json(path: str, body: Any, params: dict | None = None) -> Any:
    response = await phone.post(path, json=body, params=params or {})
    if response.is_error:
        _fail(response)
    return response.json()


async def _post_upload(path: str, file: UploadFile, params: dict | None = None) -> Any:
    """Forward an uploaded file as the raw request body (the phone takes no multipart)."""
    payload = await file.read()
    response = await phone.post(
        path,
        content=payload,
        params=params or {},
        headers={"Content-Type": file.content_type or "application/octet-stream"},
    )
    if response.is_error:
        _fail(response)
    return response.json()


async def _post_transform(
    path: str, file: UploadFile, field: str, parameters: str | None, params: dict
) -> Any:
    """Raw upload, or — when a `parameters` object is given — the JSON body
    `{<field>: base64, "parameters": {…}}`, since only the JSON path carries
    one. The query fields go along either way and override on top."""
    if parameters is None:
        return await _post_upload(path, file, params)
    try:
        parsed = json.loads(parameters)
    except json.JSONDecodeError as error:
        raise HTTPException(400, f"parameters is not valid JSON: {error}") from error
    if not isinstance(parsed, dict):
        raise HTTPException(400, "parameters must be a JSON object")
    return await _post_json(path, {field: await _file_b64(file), "parameters": parsed}, params)


def _raw(envelope: dict) -> Response:
    """Decode the phone's {content_type, data_base64} envelope to real bytes."""
    return Response(
        content=base64.b64decode(envelope["data_base64"]),
        media_type=envelope["content_type"],
    )


async def _file_b64(file: UploadFile) -> str:
    return base64.b64encode(await file.read()).decode()


async def _passthrough(path: str, params: Any = None) -> StreamingResponse:
    """Relay a chunked broadcast body straight through, preserving its type.

    Same machinery as the chat SSE route: no `Content-Length`, so the response
    stays chunked all the way to the caller, and the upstream connection is
    closed when the client disconnects. The 30 s idle timeout and the
    one-session-per-modality rule are the phone's — this proxy holds the slot
    for as long as its own client stays attached.
    """
    # No read timeout (the stream runs until the viewer leaves), but connecting
    # gives up after 10 s instead of hanging on an unreachable phone.
    request = phone.build_request(
        "GET", path, params=params or {}, timeout=httpx.Timeout(10.0, read=None)
    )
    upstream = await phone.send(request, stream=True)
    if upstream.is_error:
        await upstream.aread()
        await upstream.aclose()
        _fail(upstream)
    async def relay():
        # Close the phone's stream on every path, as the chat route does: a
        # background task doesn't run on a mid-stream error, and a dropped
        # viewer would keep the phone's one broadcast slot (next client: 429).
        try:
            async for chunk in upstream.aiter_raw():
                yield chunk
        finally:
            await upstream.aclose()

    return StreamingResponse(
        relay(),
        media_type=upstream.headers.get("content-type", "application/octet-stream"),
    )


# ------------------------------------------------------------- body models


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="allow")

    role: Literal["system", "developer", "user", "assistant"]  # developer = system
    # string or OpenAI text-parts; a missing one is the phone's 400, not a 422 here
    content: Any = None


class ChatRequest(BaseModel):
    """OpenAI chat body. Fields not declared here (`max_completion_tokens`,
    `stream_options`, `stop`, `n`, `tools`, `tool_choice`, `functions`, …) are
    forwarded unchanged, so the phone applies or rejects them itself."""

    model_config = ConfigDict(extra="allow")

    messages: list[ChatMessage]
    temperature: float | None = None
    max_tokens: int | None = None
    stream: bool = False
    response_format: dict | None = None
    model: str | None = None  # accepted and ignored by the phone


class ImageGenRequest(BaseModel):
    prompt: str
    n: int = 1
    style: str | None = None  # animation | illustration | sketch


class ImageStylizeRequest(BaseModel):
    image_base64: str
    prompt: str | None = None  # optional concept layered on the photo
    n: int = 1
    style: str | None = None


class VoiceRespeakRequest(BaseModel):
    audio_base64: str
    voice: str | None = None  # identifier or BCP-47 language code
    locale: str | None = None
    parameters: dict | None = None


class SpeakRequest(BaseModel):
    text: str
    voice: str | None = None  # identifier or BCP-47 language code
    rate: float | None = None  # 0–1
    pitch: float | None = None  # 0.5–2


class TranslateRequest(BaseModel):
    text: str | None = None
    texts: list[str] | None = None
    source: str | None = None
    target: str


class NlpAnalyzeRequest(BaseModel):
    text: str
    features: list[str] | None = None  # language | sentiment | entities | tokens


class NlpEmbedRequest(BaseModel):
    text: str | None = None  # one text, or…
    texts: list[str] | None = None  # …several


class NlpSimilarityRequest(BaseModel):
    text_a: str
    text_b: str


# ------------------------------------------------------------------ server


@app.get("/", tags=["Server"])
async def service_info() -> Any:
    """The phone's service-info document."""
    return await _get("/")


@app.get("/health", tags=["Server"])
async def health() -> Any:
    """Liveness of the phone server (with uptime)."""
    return await _get("/health")


@app.get("/v1/capabilities", tags=["Server"])
async def capabilities() -> Any:
    """Every capability with live availability and reasons."""
    return await _get("/v1/capabilities")


@app.get("/phone", tags=["Server"])
async def phone_overview() -> Any:
    """Compact health + capability overview (proxy convenience, not a phone route)."""
    health_body = await _get("/health")
    caps = await _get("/v1/capabilities")
    return {
        "health": health_body,
        "capabilities": [{"id": c["id"], "available": c["available"]} for c in caps],
    }


# -------------------------------------------------------------------- chat


@app.get("/v1/models", tags=["Chat"])
async def models() -> Any:
    """OpenAI model list; contains apple-fm when Apple Intelligence is available."""
    return await _get("/v1/models")


@app.post("/v1/chat/completions", tags=["Chat"])
async def chat_completions(body: ChatRequest) -> Any:
    """OpenAI-compatible chat; set `stream: true` for Server-Sent Events."""
    payload = body.model_dump(exclude_none=True)
    if body.stream:
        request = phone.build_request("POST", "/v1/chat/completions", json=payload)
        upstream = await phone.send(request, stream=True)
        if upstream.is_error:
            # An error before the first token arrives as a real status + JSON body.
            await upstream.aread()
            await upstream.aclose()
            _fail(upstream)
        async def relay():
            # Close the phone's stream on every path: done, client gone, or a
            # read error mid-stream (where the background task never runs).
            try:
                async for chunk in upstream.aiter_raw():
                    yield chunk
            finally:
                await upstream.aclose()

        return StreamingResponse(relay(), media_type="text/event-stream")
    return await _post_json("/v1/chat/completions", payload)


# ------------------------------------------------------------------ vision


@app.post("/v1/vision/ocr", tags=["Vision"])
async def vision_ocr(
    file: UploadFile = File(...),
    level: Literal["accurate", "fast"] | None = None,
    languages: str | None = None,
    correction: bool | None = None,
) -> Any:
    """Text + per-line boxes and confidence."""
    return await _post_upload(
        "/v1/vision/ocr", file, _params(level=level, languages=languages, correction=correction)
    )


@app.post("/v1/vision/barcodes", tags=["Vision"])
async def vision_barcodes(
    file: UploadFile = File(...), symbologies: str | None = None
) -> Any:
    """QR/EAN/Code128/… payloads + boxes."""
    return await _post_upload("/v1/vision/barcodes", file, _params(symbologies=symbologies))


@app.post("/v1/vision/classify", tags=["Vision"])
async def vision_classify(
    file: UploadFile = File(...),
    top_k: int | None = None,
    min_confidence: float | None = None,
) -> Any:
    """~1000-class image labels."""
    return await _post_upload(
        "/v1/vision/classify", file, _params(top_k=top_k, min_confidence=min_confidence)
    )


@app.post("/v1/vision/feature-print", tags=["Vision"])
async def vision_feature_print(file: UploadFile = File(...)) -> Any:
    """Image embedding vector."""
    return await _post_upload("/v1/vision/feature-print", file)


@app.post("/v1/vision/similarity", tags=["Vision"])
async def vision_similarity(
    file_a: UploadFile = File(...), file_b: UploadFile = File(...)
) -> Any:
    """Distance between two images (lower = more similar)."""
    return await _post_json(
        "/v1/vision/similarity",
        {"image_a_base64": await _file_b64(file_a), "image_b_base64": await _file_b64(file_b)},
    )


@app.post(
    "/v1/vision/subject-mask",
    tags=["Vision"],
    response_class=Response,
    responses={200: {"content": {"image/png": {}}}},
)
async def vision_subject_mask(
    file: UploadFile = File(...),
    mode: Literal["cutout", "mask"] | None = None,
    crop: bool | None = None,
) -> Response:
    """Background removal — returns the PNG directly (the phone returns a JSON envelope)."""
    return _raw(await _post_upload("/v1/vision/subject-mask", file, _params(mode=mode, crop=crop)))


@app.post(
    "/v1/vision/person-segmentation",
    tags=["Vision"],
    response_class=Response,
    responses={200: {"content": {"image/png": {}}}},
)
async def vision_person_segmentation(
    file: UploadFile = File(...),
    quality: Literal["fast", "balanced", "accurate"] | None = None,
) -> Response:
    """Person mask — returns the PNG directly."""
    return _raw(
        await _post_upload("/v1/vision/person-segmentation", file, _params(quality=quality))
    )


@app.post("/v1/vision/faces", tags=["Vision"])
async def vision_faces(file: UploadFile = File(...)) -> Any:
    """Face boxes, roll/yaw/pitch, landmarks."""
    return await _post_upload("/v1/vision/faces", file)


@app.post("/v1/vision/body-pose", tags=["Vision"])
async def vision_body_pose(file: UploadFile = File(...)) -> Any:
    """Body-pose joints per person."""
    return await _post_upload("/v1/vision/body-pose", file)


@app.post("/v1/vision/hand-pose", tags=["Vision"])
async def vision_hand_pose(
    file: UploadFile = File(...), max_hands: int | None = None
) -> Any:
    """Hand joints with chirality."""
    return await _post_upload("/v1/vision/hand-pose", file, _params(max_hands=max_hands))


@app.post("/v1/vision/document", tags=["Vision"])
async def vision_document(
    file: UploadFile = File(...),
    correct: bool | None = None,
    format: str | None = None,  # png | jpeg (jpg, any case) — the phone checks it
) -> Any:
    """Document quad + perspective-corrected scan (JSON envelope, as the phone sends it)."""
    return await _post_upload(
        "/v1/vision/document", file, _params(correct=correct, format=format)
    )


# ------------------------------------------------------------ image gen


@app.post("/v1/images/generations", tags=["Image generation"])
async def images_generations(body: ImageGenRequest) -> Any:
    """Generate 1–4 images (needs Apple Intelligence)."""
    return await _post_json("/v1/images/generations", body.model_dump(exclude_none=True))


@app.post("/v1/images/stylize", tags=["Image generation"])
async def images_stylize(body: ImageStylizeRequest) -> Any:
    """Restyle a photo of a person (needs Apple Intelligence)."""
    return await _post_json("/v1/images/stylize", body.model_dump(exclude_none=True))


@app.get("/v1/images/styles", tags=["Image generation"])
async def images_styles() -> Any:
    """Generation styles available on the device."""
    return await _get("/v1/images/styles")


# ------------------------------------------------------------------ speech


@app.post(
    "/v1/speech/speak",
    tags=["Speech"],
    response_class=Response,
    responses={200: {"content": {"audio/wav": {}}}},
)
async def speech_speak(body: SpeakRequest) -> Response:
    """Text-to-speech — returns the WAV directly (the phone returns a JSON envelope)."""
    return _raw(await _post_json("/v1/speech/speak", body.model_dump(exclude_none=True)))


@app.get("/v1/speech/voices", tags=["Speech"])
async def speech_voices() -> Any:
    """All installed voices."""
    return await _get("/v1/speech/voices")


@app.post("/v1/speech/transcribe", tags=["Speech"])
async def speech_transcribe(
    file: UploadFile = File(...),
    locale: str | None = None,
    download: bool | None = None,
) -> Any:
    """On-device speech-to-text; `download=true` opts into fetching a missing model."""
    return await _post_upload(
        "/v1/speech/transcribe", file, _params(locale=locale, download=download)
    )


@app.get("/v1/speech/transcribe/locales", tags=["Speech"])
async def speech_transcribe_locales() -> Any:
    """Transcription languages: supported vs installed."""
    return await _get("/v1/speech/transcribe/locales")


# ------------------------------------------------------------- translation


@app.get("/v1/translation/languages", tags=["Translation"])
async def translation_languages(
    source: str | None = None, target: str | None = None
) -> Any:
    """Supported languages; pass source+target for pair_status."""
    return await _get("/v1/translation/languages", _params(source=source, target=target))


@app.post("/v1/translation/translate", tags=["Translation"])
async def translation_translate(body: TranslateRequest) -> Any:
    """Offline translation (pairs must be downloaded on the phone)."""
    return await _post_json("/v1/translation/translate", body.model_dump(exclude_none=True))


# --------------------------------------------------------------------- nlp


@app.post("/v1/nlp/analyze", tags=["NLP"])
async def nlp_analyze(body: NlpAnalyzeRequest) -> Any:
    """Language, sentiment, entities, tokens."""
    return await _post_json("/v1/nlp/analyze", body.model_dump(exclude_none=True))


@app.post("/v1/nlp/embed", tags=["NLP"])
async def nlp_embed(body: NlpEmbedRequest) -> Any:
    """Sentence embeddings."""
    return await _post_json("/v1/nlp/embed", body.model_dump(exclude_none=True))


@app.post("/v1/nlp/similarity", tags=["NLP"])
async def nlp_similarity(body: NlpSimilarityRequest) -> Any:
    """Semantic distance between two texts."""
    return await _post_json("/v1/nlp/similarity", body.model_dump(exclude_none=True))


# ------------------------------------------------------------ face effects


@app.get("/v1/face/presets", tags=["Face effects"])
async def face_presets() -> Any:
    """Face presets and style names."""
    return await _get("/v1/face/presets")


@app.post("/v1/face/transform", tags=["Face effects"])
async def face_transform(
    file: UploadFile = File(...),
    preset: str | None = None,
    format: str | None = None,
    eye_size: float | None = None,
    nose_width: float | None = None,
    mouth_size: float | None = None,
    chin_length: float | None = None,
    face_width: float | None = None,
    swirl: float | None = None,
    smoothing: float | None = None,
    warmth: float | None = None,
    style: str | None = None,
    style_amount: float | None = None,
    mask_to_face: bool | None = None,
    parameters: str | None = Form(
        None,
        description='Face parameters as a JSON object, e.g. {"mask_feather": 0.4}. '
        "Replaces the preset; the query fields still override on top.",
    ),
) -> Any:
    """Reshape and restyle the faces in a photo. `faces: 0` means no face was
    found and the image came back unchanged — not an error."""
    return await _post_transform(
        "/v1/face/transform",
        file,
        "image_base64",
        parameters,
        _params(
            preset=preset,
            format=format,
            eye_size=eye_size,
            nose_width=nose_width,
            mouth_size=mouth_size,
            chin_length=chin_length,
            face_width=face_width,
            swirl=swirl,
            smoothing=smoothing,
            warmth=warmth,
            style=style,
            style_amount=style_amount,
            mask_to_face=mask_to_face,
        ),
    )


@app.get("/v1/face/broadcast", tags=["Face effects"])
async def face_broadcast(request: Request, preset: str | None = None) -> StreamingResponse:
    """MJPEG of the phone's own transformed camera. Renders in a bare <img src>.
    Every query parameter is forwarded, so per-field overrides work too."""
    return await _passthrough("/v1/face/broadcast", request.query_params.multi_items())


# ----------------------------------------------------------- voice effects


@app.get("/v1/voice/presets", tags=["Voice effects"])
async def voice_presets() -> Any:
    """Voice presets plus the accepted distortion and reverb preset names."""
    return await _get("/v1/voice/presets")


@app.post(
    "/v1/voice/transform",
    tags=["Voice effects"],
    response_class=Response,
    responses={200: {"content": {"audio/wav": {}}}},
)
async def voice_transform(
    file: UploadFile = File(...),
    preset: str | None = None,
    pitch_cents: float | None = None,
    rate: float | None = None,
    brightness: float | None = None,
    throat: float | None = None,
    distortion: float | None = None,
    reverb: float | None = None,
    gain_db: float | None = None,
    parameters: str | None = Form(
        None,
        description='Voice parameters as a JSON object, e.g. {"reverb_preset": "cathedral"}. '
        "Replaces the preset; the query fields still override on top.",
    ),
) -> Response:
    """Apply the voice changer to a clip; returns WAV bytes."""
    envelope = await _post_transform(
        "/v1/voice/transform",
        file,
        "audio_base64",
        parameters,
        _params(
            preset=preset,
            pitch_cents=pitch_cents,
            rate=rate,
            brightness=brightness,
            throat=throat,
            distortion=distortion,
            reverb=reverb,
            gain_db=gain_db,
        ),
    )
    return _raw(envelope)


@app.post("/v1/voice/analyze", tags=["Voice effects"])
async def voice_analyze(file: UploadFile = File(...)) -> Any:
    """Acoustic profile of a voice. `voiced_ratio` below 0.1 means the F0
    estimate is not trustworthy."""
    return await _post_upload("/v1/voice/analyze", file)


@app.post("/v1/voice/respeak", tags=["Voice effects"])
async def voice_respeak(body: VoiceRespeakRequest) -> Any:
    """Transcribe a clip and speak it back through a system voice. Returns the
    envelope including the recognised `text`."""
    return await _post_json("/v1/voice/respeak", body.model_dump(exclude_none=True))


@app.get("/v1/voice/broadcast", tags=["Voice effects"])
async def voice_broadcast(request: Request, preset: str | None = None) -> StreamingResponse:
    """Streaming WAV of the phone's own transformed microphone. Every query
    parameter is forwarded, so per-field overrides work too."""
    return await _passthrough("/v1/voice/broadcast", request.query_params.multi_items())


# ------------------------------------------------------------------- audio


@app.post("/v1/sound/classify", tags=["Audio"])
async def sound_classify(
    file: UploadFile = File(...),
    window: float | None = None,
    top_k: int | None = None,
) -> Any:
    """Sound-event classification over sliding windows."""
    return await _post_upload("/v1/sound/classify", file, _params(window=window, top_k=top_k))


@app.get("/v1/sound/labels", tags=["Audio"])
async def sound_labels() -> Any:
    """All sound-classifier labels."""
    return await _get("/v1/sound/labels")


@app.post("/v1/shazam/match", tags=["Audio"])
async def shazam_match(file: UploadFile = File(...)) -> Any:
    """Identify a song via the Shazam catalog (needs internet)."""
    return await _post_upload("/v1/shazam/match", file)
