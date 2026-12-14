"""A fake Sidecar ML phone, faithful to the documented wire conventions.

Enough of the real API to exercise the MCP server offline: raw-body binary in,
base64 envelopes out, the `{"error": {...}}` shape, and a capability list whose
availability the tests can flip.

Response bodies come from `fixtures/phone_responses.json`, which
`scripts/record_phone_responses.py` records from a real phone once per release,
so the fake answers with the phone's own keys and values. Two things stay in
this file on purpose:

- the validation logic (400s, 503 gating) and the capability list, which the
  tests flip;
- `PINNED` values: fields whose content depends on the input. The recorder
  sends a plain gradient PNG and a short clip, so a real recording has no face,
  no text and no skeleton in it; the tests need one, so these fields are set
  here on top of the recorded body.
"""

from __future__ import annotations

import base64
import copy
import json
import math
from pathlib import Path

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

# A 1x1 transparent PNG.
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"
    "YPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
)
# A minimal 44-byte WAV header with no samples.
WAV = b"RIFF$\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00" + b"\x00" * 24

# The capability list is test state, not a recording: tests flip availability,
# image-gen is deliberately off, and test_gating.py pins these ids against
# docs/api/server.md. The recorded list is checked against the docs instead.
CAPABILITIES = [
    {"id": "chat", "name": "Chat", "category": "language", "available": True,
     "requires_network": False, "summary": "",
     "endpoints": ["POST /v1/chat/completions", "GET /v1/models"]},
    {"id": "vision-ocr", "name": "Text Recognition (OCR)", "category": "vision",
     "available": True, "requires_network": False, "summary": "",
     "endpoints": ["POST /v1/vision/ocr"]},
    {"id": "vision-analysis", "name": "Image Analysis", "category": "vision",
     "available": True, "requires_network": False, "summary": "",
     "endpoints": ["POST /v1/vision/barcodes", "POST /v1/vision/classify",
                   "POST /v1/vision/feature-print", "POST /v1/vision/similarity"]},
    {"id": "vision-detectors", "name": "Detectors", "category": "vision",
     "available": True, "requires_network": False, "summary": "",
     "endpoints": ["POST /v1/vision/faces", "POST /v1/vision/body-pose",
                   "POST /v1/vision/hand-pose", "POST /v1/vision/document"]},
    {"id": "vision-subjects", "name": "Subjects", "category": "vision",
     "available": True, "requires_network": False, "summary": "",
     "endpoints": ["POST /v1/vision/subject-mask",
                   "POST /v1/vision/person-segmentation"]},
    {"id": "nlp", "name": "NLP", "category": "text", "available": True,
     "requires_network": False, "summary": "",
     "endpoints": ["POST /v1/nlp/analyze", "POST /v1/nlp/embed",
                   "POST /v1/nlp/similarity"]},
    {"id": "speech-speak", "name": "Speech Synthesis", "category": "speech",
     "available": True, "requires_network": False, "summary": "",
     "endpoints": ["POST /v1/speech/speak", "GET /v1/speech/voices"]},
    {"id": "speech-transcribe", "name": "Transcription", "category": "speech",
     "available": True, "requires_network": False, "summary": "",
     "endpoints": ["POST /v1/speech/transcribe",
                   "GET /v1/speech/transcribe/locales"]},
    {"id": "sound", "name": "Sound", "category": "audio", "available": True,
     "requires_network": False, "summary": "",
     "endpoints": ["POST /v1/sound/classify", "GET /v1/sound/labels"]},
    {"id": "shazam", "name": "Song ID", "category": "audio", "available": True,
     "requires_network": True, "summary": "",
     "endpoints": ["POST /v1/shazam/match"]},
    {"id": "translation", "name": "Translation", "category": "language",
     "available": True, "requires_network": False, "summary": "",
     "endpoints": ["POST /v1/translation/translate",
                   "GET /v1/translation/languages"]},
    {"id": "voice-fx", "name": "Voice Changer", "category": "speech",
     "available": True, "requires_network": False, "summary": "",
     "endpoints": ["GET /v1/voice/presets", "POST /v1/voice/transform",
                   "POST /v1/voice/analyze",
                   "POST /v1/voice/respeak", "GET /v1/voice/stream",
                   "GET /v1/voice/broadcast"]},
    {"id": "face-fx", "name": "Face Changer", "category": "vision",
     "available": True, "requires_network": False, "summary": "",
     "endpoints": ["GET /v1/face/presets", "POST /v1/face/transform",
                   "GET /v1/face/stream", "GET /v1/face/broadcast"]},
    # Deliberately unavailable — the device-varies case the server must handle.
    {"id": "image-gen", "name": "Image Generation", "category": "vision",
     "available": False, "requires_network": False, "summary": "",
     "reason": "This device does not support Apple Intelligence.",
     "endpoints": ["POST /v1/images/generations", "POST /v1/images/stylize",
                   "GET /v1/images/styles"]},
]


FIXTURES_PATH = Path(__file__).parent / "fixtures" / "phone_responses.json"
FIXTURES = json.loads(FIXTURES_PATH.read_text())
RESPONSES: dict[str, dict] = FIXTURES["responses"]
# Must match BASE64_MARKER in scripts/record_phone_responses.py.
BASE64_MARKER_PREFIX = "<base64 omitted"


def _hydrate(value, data: bytes = PNG):
    """Swap each base64 marker for real bytes: WAV next to an audio content
    type, PNG otherwise, so the MCP tools can decode what the fake returns."""
    if isinstance(value, dict):
        content_type = str(value.get("content_type", ""))
        inner = WAV if content_type.startswith("audio/") else PNG if content_type else data
        return {k: _hydrate(v, inner) for k, v in value.items()}
    if isinstance(value, list):
        return [_hydrate(item, data) for item in value]
    if isinstance(value, str) and value.startswith(BASE64_MARKER_PREFIX):
        return base64.b64encode(data).decode()
    return value


def recorded(route: str) -> dict | list:
    """The fixture body for a route, as a fresh copy with real media bytes."""
    return _hydrate(copy.deepcopy(RESPONSES[route]["body"]))


# Input-dependent fields, set on top of the recorded body (see the module
# docstring). Everything not listed here is the phone's own answer.
PINNED: dict[str, dict] = {
    "POST /v1/vision/ocr": {
        "text": "HELLO WORLD",
        "lines": [{"text": "HELLO WORLD", "confidence": 0.98,
                   "box_px": {"x": 1.0, "y": 2.0, "width": 90.0, "height": 20.0}}],
    },
    "POST /v1/vision/barcodes": {
        "barcodes": [{"symbology": "qr", "payload": "https://example.com",
                      "box_px": {"x": 0, "y": 0, "width": 10, "height": 10}}],
    },
    "POST /v1/vision/classify": {
        "classifications": [{"label": "cat", "confidence": 0.91},
                            {"label": "mammal", "confidence": 0.72}],
    },
    "POST /v1/vision/similarity": {"distance": 0.21, "similarity_hint": "near duplicate"},
    "POST /v1/vision/faces": {
        "faces": [{"box_px": {"x": 1, "y": 2, "width": 30, "height": 30},
                   "yaw_deg": 1.5, "pitch_deg": -2.0, "roll_deg": 0.5,
                   "landmarks": {"left_pupil": [{"x": 1.0, "y": 2.0}],
                                 "face_contour": [{"x": 0, "y": 0}] * 40}}],
    },
    "POST /v1/vision/body-pose": {
        "persons": [{"joints": {"nose": {"x": 1, "y": 2, "confidence": 0.9},
                                "left_ear": {"x": 3, "y": 4, "confidence": 0.02}}}],
    },
    "POST /v1/vision/hand-pose": {
        "hands": [{"chirality": "right",
                   "joints": {"wrist": {"x": 1, "y": 2, "confidence": 0.95},
                              "thumb_tip": {"x": 5, "y": 6, "confidence": 0.01}}}],
    },
    "POST /v1/vision/document": {
        "detected": True, "confidence": 0.88,
        "quad_px": [{"x": 0, "y": 0}, {"x": 10, "y": 0}, {"x": 10, "y": 10}, {"x": 0, "y": 10}],
    },
    "POST /v1/voice/analyze": {"median_f0_hz": 118.4, "voiced_ratio": 0.62},
    "POST /v1/voice/respeak": {"text": "hello from the phone"},
    "POST /v1/speech/transcribe": {
        "text": "hello there",
        "segments": [{"start_s": 0.0, "end_s": 1.0, "text": "hello there"}],
    },
    "POST /v1/sound/classify": {
        "top": [{"label": "dog", "confidence": 0.7}],
        "windows": [{"start_s": 0.0, "end_s": 1.5,
                     "classifications": [{"label": "dog", "confidence": 0.7}]}],
    },
    "POST /v1/chat/completions": {"content": "Hi from the phone."},
}


def canned(route: str) -> dict:
    """The recorded body with this route's pinned fields applied."""
    body = recorded(route)
    pinned = {k: v for k, v in PINNED.get(route, {}).items() if k != "content"}
    body.update(copy.deepcopy(pinned))
    return body


class State:
    """Mutable knobs so a test can change what the phone reports."""

    def __init__(self) -> None:
        self.capabilities = [dict(c) for c in CAPABILITIES]
        self.received: list[dict] = []
        self.capability_calls = 0

    def reset(self) -> None:
        self.capabilities = [dict(c) for c in CAPABILITIES]
        self.received.clear()
        self.capability_calls = 0

    def set_available(self, capability_id: str, available: bool, reason: str = "off") -> None:
        for capability in self.capabilities:
            if capability["id"] == capability_id:
                capability["available"] = available
                if available:
                    capability.pop("reason", None)
                else:
                    capability["reason"] = reason


state = State()


def _error(status: int, code: str, message: str, type_: str = "invalid_request_error"):
    return JSONResponse(
        {"error": {"code": code, "message": message, "type": type_}}, status_code=status
    )


async def _record(request: Request) -> bytes:
    body = await request.body()
    entry = {
        "path": request.url.path,
        "content_type": request.headers.get("content-type"),
        "query": dict(request.query_params),
        "bytes": len(body),
        "authorization": request.headers.get("authorization"),
    }
    if (entry["content_type"] or "").startswith("application/json"):
        entry["body"] = json.loads(body)
    state.received.append(entry)
    return body


BOOLEANS = {"1": True, "true": True, "yes": True, "0": False, "false": False, "no": False}
SYMBOLOGIES = {"qr", "aztec", "code128", "code39", "code93", "ean13", "ean8", "pdf417",
               "datamatrix", "upce", "itf14", "codabar", "microqr"}


def _check_query(request: Request, *, booleans=(), numbers=(), choices=None):
    """The phone's documented query validation: a non-boolean / non-number
    value, or an option outside its listed choices, answers 400."""
    query = request.query_params
    for name in booleans:
        if name in query and query[name].lower() not in BOOLEANS:
            return _error(400, "bad_request", f"'{name}' must be a boolean.")
    for name in numbers:
        if name in query:
            try:
                value = float(query[name])
            except ValueError:
                value = float("nan")
            if not math.isfinite(value):
                return _error(400, "bad_request", f"'{name}' must be a number.")
    for name, allowed in (choices or {}).items():
        if name in query and query[name] not in allowed:
            return _error(400, "bad_request", f"'{name}' must be one of {sorted(allowed)}.")
    return None


def _check_parameters(body: dict, *, presets: dict | None = None, styles=None):
    """`parameters` must be an object; named presets/styles must exist."""
    parameters = body.get("parameters")
    if parameters is None:
        return None
    if not isinstance(parameters, dict):
        return _error(400, "bad_request", "'parameters' must be an object.")
    for key, valid in (presets or {}).items():
        if key in parameters and parameters[key] not in valid:
            return _error(400, "bad_request", f"Unknown {key} '{parameters[key]}'.")
    if styles is not None and parameters.get("style") not in (None, *styles):
        return _error(400, "bad_request", f"Unknown style '{parameters['style']}'.")
    return None


def _guard(route: str):
    """Mimic 503 capability_unavailable for a capability the phone has switched off."""
    for capability in state.capabilities:
        if route in capability["endpoints"] and not capability["available"]:
            return _error(
                503,
                "capability_unavailable",
                capability.get("reason", "unavailable"),
                "service_unavailable_error",
            )
    return None


def _envelope(data: bytes, content_type: str, **extra) -> dict:
    return {
        "content_type": content_type,
        "data_base64": base64.b64encode(data).decode(),
        **extra,
    }


# --------------------------------------------------------------------- routes

async def root(request: Request):
    return JSONResponse(recorded("GET /"))


async def health(request: Request):
    return JSONResponse(recorded("GET /health"))


async def capabilities(request: Request):
    state.capability_calls += 1
    return JSONResponse(state.capabilities)


async def ocr(request: Request):
    if (blocked := _guard("POST /v1/vision/ocr")) is not None:
        return blocked
    if (bad := _check_query(request, booleans=["correction"],
                            choices={"level": {"accurate", "fast"}})) is not None:
        return bad
    await _record(request)
    return JSONResponse(canned("POST /v1/vision/ocr"))


async def barcodes(request: Request):
    names = [n.strip() for n in request.query_params.get("symbologies", "").split(",")]
    unknown = sorted({n for n in names if n} - SYMBOLOGIES)
    if unknown:
        return _error(400, "bad_request", f"Unknown symbologies {unknown}.")
    await _record(request)
    return JSONResponse(canned("POST /v1/vision/barcodes"))


async def classify(request: Request):
    await _record(request)
    return JSONResponse(canned("POST /v1/vision/classify"))


async def feature_print(request: Request):
    await _record(request)
    return JSONResponse(canned("POST /v1/vision/feature-print"))


async def similarity(request: Request):
    body = await request.json()
    if "image_a_base64" not in body or "image_b_base64" not in body:
        return _error(400, "bad_request", "Invalid JSON body: missing key 'image_a_base64'")
    state.received.append({"path": request.url.path, "content_type": request.headers.get("content-type")})
    return JSONResponse(canned("POST /v1/vision/similarity"))


async def subject_mask(request: Request):
    if (bad := _check_query(request, booleans=["crop"],
                            choices={"mode": {"cutout", "mask"}})) is not None:
        return bad
    await _record(request)
    return JSONResponse(canned("POST /v1/vision/subject-mask"))


async def person_segmentation(request: Request):
    await _record(request)
    return JSONResponse(canned("POST /v1/vision/person-segmentation"))


async def faces(request: Request):
    await _record(request)
    return JSONResponse(canned("POST /v1/vision/faces"))


async def body_pose(request: Request):
    await _record(request)
    return JSONResponse(canned("POST /v1/vision/body-pose"))


async def hand_pose(request: Request):
    await _record(request)
    return JSONResponse(canned("POST /v1/vision/hand-pose"))


async def document(request: Request):
    if (bad := _check_query(request, booleans=["correct"],
                            choices={"format": {"png", "jpeg", "jpg"}})) is not None:
        return bad
    await _record(request)
    corrected = BOOLEANS[request.query_params.get("correct", "true").lower()]
    body = canned("POST /v1/vision/document")
    scan = body.pop("corrected", None)
    if corrected:
        # A recording of a plain sample finds no document, so it may carry no
        # scan; the envelope shape is the one every binary route uses.
        body["corrected"] = scan or _envelope(PNG, "image/png", width=1, height=1)
    return JSONResponse(body)


def _bad_n(body: dict):
    n = body.get("n", 1)
    if not isinstance(n, int) or not 1 <= n <= 4:
        return _error(400, "bad_request", f"'n' must be between 1 and 4; got {n}.")
    return None


def _too_long(**texts):
    for name, text in texts.items():
        if isinstance(text, str) and len(text) > 10_000:
            return _error(
                400, "bad_request",
                f"'{name}' has {len(text)} characters; the limit is 10000.",
            )
    return None


def _generated(route: str, n: int) -> dict:
    body = canned(route)
    item = (body.get("data") or [{"b64_json": base64.b64encode(PNG).decode()}])[0]
    body["data"] = [copy.deepcopy(item) for _ in range(n)]
    return body


async def images_generations(request: Request):
    if (blocked := _guard("POST /v1/images/generations")) is not None:
        return blocked
    body = await request.json()
    if not str(body.get("prompt", "")).strip():
        return _error(400, "bad_request", "'prompt' must not be empty.")
    if (bad := _bad_n(body)) is not None:
        return bad
    return JSONResponse(_generated("POST /v1/images/generations", int(body.get("n", 1))))


async def images_stylize(request: Request):
    if (blocked := _guard("POST /v1/images/stylize")) is not None:
        return blocked
    body = await request.json()
    if not body.get("image_base64"):
        return _error(400, "bad_request", "'image_base64' is not valid base64.")
    if (bad := _bad_n(body)) is not None:
        return bad
    state.received.append({"path": request.url.path, "body": body})
    return JSONResponse(_generated("POST /v1/images/stylize", int(body.get("n", 1))))


async def images_styles(request: Request):
    if (blocked := _guard("GET /v1/images/styles")) is not None:
        return blocked
    return JSONResponse(recorded("GET /v1/images/styles"))


# ------------------------------------------------------------- voice effects

# The phone validates preset names against this same table.
VOICE_PRESETS = recorded("GET /v1/voice/presets")


async def voice_presets(request: Request):
    return JSONResponse(recorded("GET /v1/voice/presets"))


async def voice_transform(request: Request):
    if (bad := _check_query(request, numbers=["pitch_cents", "rate", "brightness", "throat",
                                              "distortion", "reverb", "gain_db"])) is not None:
        return bad
    await _record(request)
    body = state.received[-1].get("body")
    if body is not None:
        if not body.get("audio_base64"):
            return _error(400, "bad_request", "JSON body must contain valid 'audio_base64'.")
        if (bad := _check_parameters(body, presets={
                "reverb_preset": VOICE_PRESETS["reverb_presets"],
                "distortion_preset": VOICE_PRESETS["distortion_presets"]})) is not None:
            return bad
    return JSONResponse(canned("POST /v1/voice/transform"))


async def voice_analyze(request: Request):
    await _record(request)
    return JSONResponse(canned("POST /v1/voice/analyze"))


async def voice_respeak(request: Request):
    body = await request.json()
    if not body.get("audio_base64"):
        return _error(400, "bad_request", "JSON body must contain valid 'audio_base64'.")
    if (bad := _check_parameters(body, presets={
            "reverb_preset": VOICE_PRESETS["reverb_presets"],
            "distortion_preset": VOICE_PRESETS["distortion_presets"]})) is not None:
        return bad
    state.received.append({"path": request.url.path, "body": body})
    return JSONResponse(canned("POST /v1/voice/respeak"))


# -------------------------------------------------------------- face effects

FACE_PRESETS = recorded("GET /v1/face/presets")


async def face_presets(request: Request):
    if (blocked := _guard("GET /v1/face/presets")) is not None:
        return blocked
    return JSONResponse(recorded("GET /v1/face/presets"))


async def face_transform(request: Request):
    if (blocked := _guard("POST /v1/face/transform")) is not None:
        return blocked
    if (bad := _check_query(request, booleans=["mask_to_face"],
                            choices={"format": {"png", "jpeg", "jpg"}})) is not None:
        return bad
    await _record(request)
    body = state.received[-1].get("body")
    if body is not None:
        if not body.get("image_base64"):
            return _error(400, "bad_request", "JSON body must contain valid 'image_base64'.")
        if (bad := _check_parameters(body, styles=FACE_PRESETS["styles"])) is not None:
            return bad
    # `faces: 0` is the no-face-found case, which callers must not treat as an
    # error; the query flag lets a test drive it.
    response = canned("POST /v1/face/transform")
    response["faces"] = 0 if request.query_params.get("preset") == "noface" else 1
    return JSONResponse(response)


async def speak(request: Request):
    body = await request.json()
    if not body.get("text"):
        return _error(400, "bad_request", "Invalid JSON body: missing key 'text'")
    for name in ("rate", "pitch"):
        if name in body and not isinstance(body[name], (int, float)):
            return _error(400, "bad_request", f"Invalid JSON body: expected a number at '{name}'")
    state.received.append({"path": request.url.path, "body": body})
    return JSONResponse(canned("POST /v1/speech/speak"))


async def voices(request: Request):
    return JSONResponse(recorded("GET /v1/speech/voices"))


async def transcribe(request: Request):
    if (bad := _check_query(request, booleans=["download"])) is not None:
        return bad
    await _record(request)
    return JSONResponse(canned("POST /v1/speech/transcribe"))


async def transcribe_locales(request: Request):
    return JSONResponse(recorded("GET /v1/speech/transcribe/locales"))


async def translation_languages(request: Request):
    payload = recorded("GET /v1/translation/languages")
    # Recorded with a target; without one the phone omits pair_status.
    if not request.query_params.get("target"):
        payload.pop("pair_status", None)
    return JSONResponse(payload)


async def translate(request: Request):
    body = await request.json()
    if not body.get("target"):
        return _error(400, "bad_request", "Invalid JSON body: missing key 'target'")
    items = body.get("texts") or [body.get("text", "")]
    state.received.append({"path": request.url.path, "body": body})
    response = canned("POST /v1/translation/translate")
    template = (response.get("translations") or [{}])[0]
    # Echo the input so tests can see what was sent; keep the phone's item keys.
    response["translations"] = [{**template, "text": f"[{body['target']}] {t}"} for t in items]
    return JSONResponse(response)


async def nlp_analyze(request: Request):
    body = await request.json()
    features = body.get("features")
    if features is not None:
        valid = {"language", "sentiment", "entities", "tokens"}
        unknown = {str(f).lower() for f in features} - valid
        if unknown or not features:
            return _error(400, "bad_request",
                          f"Unknown features; valid: {sorted(valid)}.")
    state.received.append({"path": request.url.path, "body": body})
    return JSONResponse(canned("POST /v1/nlp/analyze"))


async def nlp_embed(request: Request):
    body = await request.json()
    texts = body.get("texts") or [body.get("text", "")]
    for i, text in enumerate(texts):
        if (bad := _too_long(**{f"texts[{i}]": text})) is not None:
            return bad
    response = canned("POST /v1/nlp/embed")
    vector = response["embeddings"][0]
    response["embeddings"] = [list(vector) for _ in texts]
    return JSONResponse(response)


async def nlp_similarity(request: Request):
    body = await request.json()
    if (bad := _too_long(text_a=body.get("text_a"), text_b=body.get("text_b"))) is not None:
        return bad
    return JSONResponse(canned("POST /v1/nlp/similarity"))


async def sound_classify(request: Request):
    if (blocked := _guard("POST /v1/sound/classify")) is not None:
        return blocked
    if (bad := _check_query(request, numbers=["window", "top_k"])) is not None:
        return bad
    await _record(request)
    return JSONResponse(canned("POST /v1/sound/classify"))


async def sound_labels(request: Request):
    return JSONResponse(recorded("GET /v1/sound/labels"))


async def shazam(request: Request):
    await _record(request)
    return JSONResponse(canned("POST /v1/shazam/match"))


async def models(request: Request):
    return JSONResponse(recorded("GET /v1/models"))


async def chat_completions(request: Request):
    body = await request.json()
    if not body.get("messages"):
        return _error(400, "bad_request", "Invalid JSON body: missing key 'messages'")
    state.received.append({"path": request.url.path, "body": body})
    response = canned("POST /v1/chat/completions")
    choice = (response.get("choices") or [{}])[0]
    # `length` when the answer used the whole max_tokens budget; the
    # fake's answer is 5 tokens, so a cap at or below that cuts it off.
    choice["finish_reason"] = "length" if body.get("max_tokens", 99) <= 5 else "stop"
    choice["message"] = {**choice.get("message", {}), "role": "assistant",
                         "content": PINNED["POST /v1/chat/completions"]["content"]}
    response["choices"] = [choice]
    return JSONResponse(response)


app = Starlette(routes=[
    Route("/", root),
    Route("/health", health),
    Route("/v1/capabilities", capabilities),
    Route("/v1/models", models),
    Route("/v1/chat/completions", chat_completions, methods=["POST"]),
    Route("/v1/vision/ocr", ocr, methods=["POST"]),
    Route("/v1/vision/barcodes", barcodes, methods=["POST"]),
    Route("/v1/vision/classify", classify, methods=["POST"]),
    Route("/v1/vision/feature-print", feature_print, methods=["POST"]),
    Route("/v1/vision/similarity", similarity, methods=["POST"]),
    Route("/v1/vision/subject-mask", subject_mask, methods=["POST"]),
    Route("/v1/vision/person-segmentation", person_segmentation, methods=["POST"]),
    Route("/v1/vision/faces", faces, methods=["POST"]),
    Route("/v1/vision/body-pose", body_pose, methods=["POST"]),
    Route("/v1/vision/hand-pose", hand_pose, methods=["POST"]),
    Route("/v1/vision/document", document, methods=["POST"]),
    Route("/v1/images/generations", images_generations, methods=["POST"]),
    Route("/v1/images/stylize", images_stylize, methods=["POST"]),
    Route("/v1/images/styles", images_styles),
    Route("/v1/voice/presets", voice_presets),
    Route("/v1/voice/transform", voice_transform, methods=["POST"]),
    Route("/v1/voice/analyze", voice_analyze, methods=["POST"]),
    Route("/v1/voice/respeak", voice_respeak, methods=["POST"]),
    Route("/v1/face/presets", face_presets),
    Route("/v1/face/transform", face_transform, methods=["POST"]),
    Route("/v1/speech/speak", speak, methods=["POST"]),
    Route("/v1/speech/voices", voices),
    Route("/v1/speech/transcribe", transcribe, methods=["POST"]),
    Route("/v1/speech/transcribe/locales", transcribe_locales),
    Route("/v1/translation/languages", translation_languages),
    Route("/v1/translation/translate", translate, methods=["POST"]),
    Route("/v1/nlp/analyze", nlp_analyze, methods=["POST"]),
    Route("/v1/nlp/embed", nlp_embed, methods=["POST"]),
    Route("/v1/nlp/similarity", nlp_similarity, methods=["POST"]),
    Route("/v1/sound/classify", sound_classify, methods=["POST"]),
    Route("/v1/sound/labels", sound_labels),
    Route("/v1/shazam/match", shazam, methods=["POST"]),
])
