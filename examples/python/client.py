"""Python client for the Sidecar ML iPhone server.

Plain HTTP + JSON — usable from any script, notebook or FastAPI app:

    from client import SidecarClient

    phone = SidecarClient("http://192.168.1.20:8080")
    print(phone.health())
    print(phone.ocr("receipt.jpg")["text"])

Every request is logged through loguru; silence it with
`from loguru import logger; logger.disable("client")`.
"""

from __future__ import annotations

import base64
import math
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

import httpx
from loguru import logger


def entity_text(text: str, entity: dict) -> str:
    """The substring an NLP entity points at.

    `/v1/nlp/analyze` reports entity `start`/`end` as UTF-16 code-unit offsets
    (what JavaScript strings index by), not Python code points: an emoji or
    other astral character counts as 2 units, a flag as 4. Slicing `text`
    directly would drift after the first such character, so this slices the
    UTF-16 encoding instead. Combining marks are their own code units, so
    "é" written as e + U+0301 is 2 units — the same in both encodings.

        for entity in phone.analyze_text(text)["entities"]:
            print(entity["type"], entity_text(text, entity))
    """
    try:
        units = text.encode("utf-16-le")
    except UnicodeEncodeError as error:
        raise ValueError(f"text is not valid Unicode: {error}") from error
    start, end = int(entity["start"]), int(entity["end"])
    if not 0 <= start <= end <= len(units) // 2:
        raise ValueError(
            f"entity offsets {start}..{end} fall outside the text "
            f"({len(units) // 2} UTF-16 units)"
        )
    try:
        return units[2 * start : 2 * end].decode("utf-16-le")
    except UnicodeDecodeError as error:
        raise ValueError(
            f"entity offsets {start}..{end} split a surrogate pair — "
            "they are not UTF-16 offsets into this text"
        ) from error


class ChatAnswer(str):
    """A chat reply: the answer text, plus `finish_reason` and `usage`.

    A `str` subclass so every existing caller of `chat()` keeps working
    unchanged; `finish_reason` is `"length"` when the reply used the whole
    `max_tokens` budget (i.e. it was cut off), else `"stop"`.
    """

    finish_reason: str | None
    usage: dict | None

    def __new__(
        cls, content: str, finish_reason: str | None = None, usage: dict | None = None
    ) -> "ChatAnswer":
        answer = super().__new__(cls, content)
        answer.finish_reason = finish_reason
        answer.usage = usage
        return answer


def _options(**kwargs: Any) -> dict:
    """Query/JSON options with unset (None) ones dropped, so the phone's
    defaults apply (httpx sends query booleans as `true`/`false`)."""
    return {key: value for key, value in kwargs.items() if value is not None}


# The phone's HTTP status for each error `code` it sends. An in-band SSE error
# frame carries only the code, so the stream path derives its status here.
ERROR_STATUS = {
    "bad_request": 400,
    "context_length_exceeded": 400,
    "content_filter": 400,
    "unsupported_language": 400,
    "unauthorized": 401,
    "forbidden": 403,
    "not_found": 404,
    "method_not_allowed": 405,
    "payload_too_large": 413,
    "image_too_large": 413,
    "busy": 429,
    "internal_error": 500,
    "not_implemented": 501,
    "capability_unavailable": 503,
    "timeout": 504,
    "request_timeout": 408,
}


def _retry_after(value: str | None) -> float | None:
    """Seconds from a `Retry-After` header (the phone sends delta-seconds)."""
    if value is None:
        return None
    try:
        seconds = float(value.strip())
    except ValueError:
        return None  # an HTTP-date; the phone never sends one
    return seconds if math.isfinite(seconds) and seconds >= 0 else None


class SidecarError(RuntimeError):
    """An error answer from the phone.

    `status` and `code` come from the phone (`code` is `http_<status>` when the
    body was not the JSON error envelope). `headers` holds the response
    headers; `retry_after` (seconds, from `Retry-After` on a 429 `busy`) and
    `allow` (the methods a 405 route accepts) are parsed from them.
    """

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        headers: httpx.Headers | dict[str, str] | None = None,
    ):
        super().__init__(f"[{status} {code}] {message}")
        self.status = status
        self.code = code
        self.message = message
        self.headers = httpx.Headers(headers or {})
        self.retry_after = _retry_after(self.headers.get("retry-after"))
        allow = self.headers.get("allow")
        self.allow = [m.strip() for m in allow.split(",") if m.strip()] if allow else None


def _elapsed(response: httpx.Response) -> str:
    try:
        return f" in {response.elapsed.total_seconds() * 1000:.0f}ms"
    except RuntimeError:  # streaming response not fully read yet
        return ""


# Wait used for a 429 `busy` that carries no usable `Retry-After`, and the
# ceiling on any wait, so a bad header cannot stall the caller for minutes.
DEFAULT_RETRY_AFTER = 5.0
MAX_RETRY_AFTER = 30.0

# A broadcast runs until the viewer stops reading, so it has no read timeout,
# but connecting still gives up: `timeout=None` left an unreachable phone
# hanging until the OS gave up on the connection.
BROADCAST_TIMEOUT = httpx.Timeout(10.0, read=None)


class SidecarClient:
    """`retries`: how many times to resend a request the phone answered with
    `429 busy`, sleeping its `Retry-After` (5 s when absent, at most 30 s)
    first. 0 (the default) raises the `SidecarError` straight away. Every
    one-shot route is stateless, so resending is safe; a streamed chat or
    broadcast is retried only while no byte of it has arrived. No other error
    is retried — a `503 capability_unavailable` will not fix itself in seconds.
    """

    # Above the phone's 120 s request timeout, so its JSON 504 `timeout`
    # arrives as a SidecarError instead of a client-side ReadTimeout.
    def __init__(
        self,
        base_url: str,
        token: str | None = None,
        timeout: float = 180.0,
        retries: int = 0,
    ):
        if retries < 0:
            raise ValueError("retries must be 0 or more")
        self.retries = retries
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        self._client = httpx.Client(
            base_url=base_url.rstrip("/"),
            headers=headers,
            # Connecting gives up after 10 s: a phone that is off the network
            # shouldn't hang for the full read timeout.
            timeout=httpx.Timeout(timeout, connect=min(10.0, timeout)),
        )

    # ------------------------------------------------------------------ core

    def _check(self, response: httpx.Response) -> Any:
        label = f"{response.request.method} {response.request.url.path}"
        if response.is_error:
            status = response.status_code
            try:
                error = response.json()["error"]
                code, message = error["code"], error["message"]
            except (KeyError, TypeError, ValueError):
                # Not the phone's JSON envelope (e.g. a proxy's HTML page):
                # still a SidecarError, so one `except` covers every error answer
                # (a network failure is an httpx.TransportError).
                code, message = f"http_{status}", response.text
            logger.warning(f"{label} → {status} [{code}]{_elapsed(response)}: {message}")
            raise SidecarError(status, code, message, response.headers)
        logger.info(f"{label} → {response.status_code}{_elapsed(response)}")
        try:
            return response.json()
        except ValueError:
            # A 2xx that isn't JSON (a captive portal or proxy page): still a
            # SidecarError, so one `except` covers every answer (a network
            # failure is an httpx.TransportError).
            raise SidecarError(
                response.status_code, "invalid_response", response.text[:200], response.headers
            ) from None

    def _wait_to_retry(self, error: SidecarError, attempt: int, label: str) -> bool:
        """Sleep before resending if `error` is a `429 busy` and retries remain."""
        if error.status != 429 or error.code != "busy" or attempt >= self.retries:
            return False
        delay = min(
            DEFAULT_RETRY_AFTER if error.retry_after is None else error.retry_after,
            MAX_RETRY_AFTER,
        )
        logger.info(
            f"{label}: phone busy, retry {attempt + 1}/{self.retries} in {delay:g}s"
        )
        time.sleep(delay)
        return True

    def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        """Send, check, and resend on `429 busy` while `retries` allow. Every
        body here is bytes or JSON (never a one-shot iterator), so it resends."""
        attempt = 0
        while True:
            try:
                return self._check(self._client.request(method, path, **kwargs))
            except SidecarError as error:
                if not self._wait_to_retry(error, attempt, f"{method} {path}"):
                    raise
            attempt += 1

    @contextmanager
    def _stream(self, method: str, path: str, **kwargs: Any) -> Iterator[httpx.Response]:
        """Open a streamed response, resending on `429 busy` only while no
        byte of the stream has arrived — an error status answers before the
        body. An in-band error after the first byte is never retried."""
        attempt = 0
        while True:
            with self._client.stream(method, path, **kwargs) as response:
                if not response.is_error:
                    yield response
                    return
                response.read()
                try:
                    self._check(response)
                except SidecarError as caught:
                    error = caught
            # Wait outside the `with`, so the failed response's connection is
            # released before the back-off rather than held through it.
            if not self._wait_to_retry(error, attempt, f"{method} {path}"):
                raise error
            attempt += 1

    def _post_file(self, path: str, file: str | Path, content_type: str, params: dict | None = None) -> Any:
        data = Path(file).read_bytes()
        return self._request(
            "POST", path, content=data, params=params or {},
            headers={"Content-Type": content_type},
        )

    def _post_json(self, path: str, body: dict) -> Any:
        return self._request("POST", path, json=body)

    def _get(self, path: str, params: dict | None = None) -> Any:
        return self._request("GET", path, params=params or {})

    # ---------------------------------------------------------------- server

    def info(self) -> dict:
        """`GET /` — app name, version and where to find the capability list."""
        return self._get("/")

    def health(self) -> dict:
        return self._get("/health")

    def capabilities(self) -> list[dict]:
        return self._get("/v1/capabilities")

    # ---------------------------------------------------------------- vision

    def ocr(
        self,
        image: str | Path,
        languages: str | None = None,
        level: str | None = None,
        correction: bool | None = None,
    ) -> dict:
        """`level`: accurate (phone default) | fast. `correction`: language-model
        correction of the recognized text (phone default true)."""
        params = _options(languages=languages or None, level=level, correction=correction)
        return self._post_file("/v1/vision/ocr", image, "image/jpeg", params)

    def barcodes(
        self, image: str | Path, symbologies: str | list[str] | None = None
    ) -> dict:
        """`symbologies` filters the codes looked for, e.g. `["qr", "ean13"]` or
        `"qr,ean13"` (default: all; an unknown name → 400)."""
        if isinstance(symbologies, (list, tuple)):
            symbologies = ",".join(symbologies)
        return self._post_file(
            "/v1/vision/barcodes", image, "image/jpeg", _options(symbologies=symbologies)
        )

    def classify(
        self, image: str | Path, top_k: int = 10, min_confidence: float | None = None
    ) -> dict:
        """Image labels; `min_confidence` (0–1, phone default 0.05) drops weaker ones."""
        return self._post_file(
            "/v1/vision/classify", image, "image/jpeg",
            _options(top_k=top_k, min_confidence=min_confidence),
        )

    def feature_print(self, image: str | Path) -> dict:
        return self._post_file("/v1/vision/feature-print", image, "image/jpeg")

    def similarity(self, image_a: str | Path, image_b: str | Path) -> dict:
        return self._post_json(
            "/v1/vision/similarity",
            {
                "image_a_base64": base64.b64encode(Path(image_a).read_bytes()).decode(),
                "image_b_base64": base64.b64encode(Path(image_b).read_bytes()).decode(),
            },
        )

    def remove_background(
        self,
        image: str | Path,
        out: str | Path,
        mode: str | None = None,
        crop: bool | None = None,
    ) -> Path:
        """Saves the PNG and returns its path. `mode`: cutout (phone default,
        transparent background) | mask (white-on-black). `crop`: cutout only —
        crop to the subject's bounding box (phone default false)."""
        result = self._post_file(
            "/v1/vision/subject-mask", image, "image/jpeg", _options(mode=mode, crop=crop)
        )
        out_path = Path(out)
        out_path.write_bytes(base64.b64decode(result["data_base64"]))
        return out_path

    def person_segmentation(
        self, image: str | Path, out: str | Path, quality: str = "balanced"
    ) -> Path:
        """Saves the person-mask PNG (quality: fast | balanced | accurate)."""
        result = self._post_file(
            "/v1/vision/person-segmentation", image, "image/jpeg", {"quality": quality}
        )
        out_path = Path(out)
        out_path.write_bytes(base64.b64decode(result["data_base64"]))
        return out_path

    def faces(self, image: str | Path) -> dict:
        return self._post_file("/v1/vision/faces", image, "image/jpeg")

    def body_pose(self, image: str | Path) -> dict:
        return self._post_file("/v1/vision/body-pose", image, "image/jpeg")

    def hand_pose(self, image: str | Path, max_hands: int = 2) -> dict:
        return self._post_file(
            "/v1/vision/hand-pose", image, "image/jpeg", {"max_hands": max_hands}
        )

    def scan_document(
        self,
        image: str | Path,
        out: str | Path | None = None,
        format: str = "png",
        correct: bool | None = None,
    ) -> dict:
        """Detect a document; `format` (png | jpeg) sets the corrected-scan
        encoding — JPEG is typically 5-10x smaller for photographed documents.
        `correct=False` skips the corrected scan (corners only), which also
        lifts the 50 MP cap to the usual 100 MP."""
        result = self._post_file(
            "/v1/vision/document",
            image,
            "image/jpeg",
            _options(format=format, correct=correct),
        )
        if out and result.get("corrected"):
            Path(out).write_bytes(base64.b64decode(result["corrected"]["data_base64"]))
        return result

    def generate_image(self, prompt: str, n: int = 1, style: str | None = None) -> list[bytes]:
        result = self._post_json(
            "/v1/images/generations", {"prompt": prompt, "n": n, "style": style}
        )
        return [base64.b64decode(item["b64_json"]) for item in result["data"]]

    def stylize_image(
        self,
        image: str | Path,
        prompt: str | None = None,
        n: int = 1,
        style: str | None = None,
    ) -> list[bytes]:
        """Restyle a photo of a person. The generative counterpart to
        `face_transform`, which instead edits the real photograph."""
        result = self._post_json(
            "/v1/images/stylize",
            {
                "image_base64": base64.b64encode(Path(image).read_bytes()).decode(),
                "prompt": prompt,
                "n": n,
                "style": style,
            },
        )
        return [base64.b64decode(item["b64_json"]) for item in result["data"]]

    def image_styles(self) -> list[str]:
        """Image-generation styles available on this device (needs Apple Intelligence)."""
        return self._get("/v1/images/styles")["styles"]

    # ------------------------------------------------------------- face effects

    def face_presets(self) -> dict:
        """`{"presets", "styles"}` — what the face changer accepts."""
        return self._get("/v1/face/presets")

    def face_transform(
        self,
        image: str | Path,
        out: str | Path | None = None,
        preset: str | None = None,
        parameters: dict | None = None,
        format: str = "png",
        overrides: dict | None = None,
    ) -> dict:
        """Reshape/restyle the faces in a photo.

        Settings layer as the phone documents: `preset`, then `parameters`
        (a full face-parameters object, which *replaces* the preset), then
        `overrides` — per-field query values such as `{"eye_size": 0.5}`
        applied on top of both.

        A photo with no face is a normal outcome, not an error — the result
        comes back untouched with `faces: 0`.
        """
        body: dict[str, Any] = {
            "image_base64": base64.b64encode(Path(image).read_bytes()).decode()
        }
        if preset:
            body["preset"] = preset
        # Present parameters replace the preset on the phone, so {} (neutral)
        # must be sent too — only None means "not given".
        if parameters is not None:
            body["parameters"] = parameters
        result = self._request(
            "POST",
            "/v1/face/transform",
            json=body,
            params=_options(**{**(overrides or {}), "format": format}),
        )
        if out:
            Path(out).write_bytes(base64.b64decode(result["result"]["data_base64"]))
        return result

    # ------------------------------------------------------------ voice effects

    def voice_presets(self) -> dict:
        """`{"presets", "distortion_presets", "reverb_presets"}`."""
        return self._get("/v1/voice/presets")

    def voice_transform(
        self,
        audio: str | Path,
        out: str | Path | None = None,
        preset: str | None = None,
        parameters: dict | None = None,
        overrides: dict | None = None,
    ) -> bytes:
        """Apply the voice changer to a clip; returns the WAV bytes.

        Settings layer as the phone documents: `preset`, then `parameters`
        (a full voice-parameters object, which *replaces* the preset), then
        `overrides` — per-field query values such as `{"pitch_cents": -200}`
        applied on top of both, so `preset="deep", overrides={...}` tweaks a
        preset without losing it.
        """
        body: dict[str, Any] = {
            "audio_base64": base64.b64encode(Path(audio).read_bytes()).decode()
        }
        if preset:
            body["preset"] = preset
        # Present parameters replace the preset on the phone, so {} (neutral)
        # must be sent too — only None means "not given".
        if parameters is not None:
            body["parameters"] = parameters
        result = self._request(
            "POST", "/v1/voice/transform", json=body, params=_options(**(overrides or {}))
        )
        wav = base64.b64decode(result["data_base64"])
        if out:
            Path(out).write_bytes(wav)
        return wav

    def voice_analyze(self, audio: str | Path) -> dict:
        """Acoustic profile of a clip. `voiced_ratio` below 0.1 means the F0
        estimate is not trustworthy."""
        return self._post_file("/v1/voice/analyze", audio, "audio/wav")

    def voice_respeak(
        self,
        audio: str | Path,
        out: str | Path | None = None,
        voice: str | None = None,
        locale: str | None = None,
        parameters: dict | None = None,
    ) -> dict:
        """Transcribe the clip and speak it back through a system voice.

        With no `voice`, the phone picks a voice in the recognition locale's language
        (pass `locale` for a non-English clip; it defaults to en-US).

        Returns the envelope including `text`; the raw `Accept: audio/wav` path
        would give bytes only, so the transcript is JSON-path-only.
        """
        result = self._post_json(
            "/v1/voice/respeak",
            {
                "audio_base64": base64.b64encode(Path(audio).read_bytes()).decode(),
                "voice": voice,
                "locale": locale,
                "parameters": parameters,
            },
        )
        if out:
            Path(out).write_bytes(base64.b64decode(result["data_base64"]))
        return result

    # ---------------------------------------------------------------- streaming

    def stream_url(self, path: str, **params: Any) -> str:
        """Absolute URL for a streaming route, carrying the token as `?token=`.

        The four streaming routes accept the token as a query parameter because
        a browser can set an `Authorization` header on neither a WebSocket
        handshake nor an `<img src>`. Use this to hand a URL to ffplay, VLC or
        a `websockets` client.
        """
        request = self._client.build_request("GET", path, params=params or None)
        url = request.url
        auth = self._client.headers.get("Authorization", "")
        if auth.startswith("Bearer "):
            url = url.copy_add_param("token", auth[7:])
        # The live streams are WebSockets: an http:// URL is refused by a
        # `websockets` client (the broadcasts stay http for ffplay/VLC).
        if path.rstrip("/").endswith("/stream"):
            url = url.copy_with(scheme="wss" if url.scheme == "https" else "ws")
        return str(url)

    def face_broadcast(self, out: str | Path | None = None, **params: Any) -> Iterator[bytes]:
        """MJPEG of the phone's own transformed camera.

        Yields raw `multipart/x-mixed-replace` bytes (boundary
        `sidecarmlframe`). Answers 503 when the app isn't supplying capture.
        """
        return self._broadcast("/v1/face/broadcast", out, params)

    def voice_broadcast(self, out: str | Path | None = None, **params: Any) -> Iterator[bytes]:
        """Streaming WAV of the phone's own transformed microphone."""
        return self._broadcast("/v1/voice/broadcast", out, params)

    def _broadcast(
        self, path: str, out: str | Path | None, params: dict
    ) -> Iterator[bytes]:
        logger.info(f"GET {path} (stream)")
        handle = Path(out).open("wb") if out else None
        try:
            with self._stream("GET", path, params=params, timeout=BROADCAST_TIMEOUT) as response:
                for chunk in response.iter_bytes():
                    if handle:
                        handle.write(chunk)
                    yield chunk
        finally:
            if handle:
                handle.close()

    def voice_stream(self) -> Any:
        """Open `GET /v1/voice/stream` — send PCM16 LE mono chunks, get them back.

        Needs the optional `websockets` package (`pip install websockets`).
        Returns the connection context manager; the caller drives the protocol,
        starting with the format frame — without it the phone assumes 44100:

            import json
            async with phone.voice_stream() as ws:
                await ws.send(json.dumps({"type": "format", "sample_rate": 48000}))
                await ws.send(pcm16_chunk)          # binary frame
                out = await ws.recv()
        """
        return self._websocket("/v1/voice/stream")

    def face_stream(self) -> Any:
        """Open `GET /v1/face/stream` — send JPEG frames, get transformed ones back.

        Needs the optional `websockets` package (`pip install websockets`).
        """
        return self._websocket("/v1/face/stream")

    def _websocket(self, path: str) -> Any:
        try:
            from websockets.asyncio.client import connect
        except ImportError as error:  # pragma: no cover - optional dependency
            raise RuntimeError(
                "The live streaming routes need the optional 'websockets' package: "
                "pip install websockets"
            ) from error
        url = self.stream_url(path).replace("http://", "ws://", 1).replace(
            "https://", "wss://", 1
        )
        logger.info(f"WS {path}")
        return connect(url)

    # ------------------------------------------------------------------ text

    def analyze_text(self, text: str, features: list[str] | None = None) -> dict:
        return self._post_json("/v1/nlp/analyze", {"text": text, "features": features})

    def embed_text(self, *texts: str) -> dict:
        """Embeds up to 256 texts, 10 000 characters each and 100 000 in total."""
        return self._post_json("/v1/nlp/embed", {"texts": list(texts)})

    def text_similarity(self, text_a: str, text_b: str) -> dict:
        """`{"distance", "cosine"}` between two texts (lower distance = closer)."""
        return self._post_json("/v1/nlp/similarity", {"text_a": text_a, "text_b": text_b})

    def translate(self, text: str, target: str, source: str | None = None) -> str:
        result = self._post_json(
            "/v1/translation/translate", {"text": text, "source": source, "target": target}
        )
        return result["translations"][0]["text"]

    def translation_languages(
        self, source: str | None = None, target: str | None = None
    ) -> dict:
        """All supported languages; pass source+target to get `pair_status`."""
        params = {}
        if source:
            params["source"] = source
        if target:
            params["target"] = target
        return self._get("/v1/translation/languages", params)

    # ------------------------------------------------------------------ chat

    def models(self) -> list[dict]:
        """OpenAI-style model list; contains `apple-fm` when the LLM is available."""
        return self._get("/v1/models")["data"]

    def chat(
        self, prompt: str, system: str | None = None, max_tokens: int | None = None
    ) -> ChatAnswer:
        """The answer text — a `str`, with `.finish_reason` (`"length"` means
        it was cut off at `max_tokens`) and `.usage` attached."""
        messages = ([{"role": "system", "content": system}] if system else []) + [
            {"role": "user", "content": prompt}
        ]
        result = self._post_json(
            "/v1/chat/completions", _options(messages=messages, max_tokens=max_tokens)
        )
        choice = result["choices"][0]
        return ChatAnswer(
            choice["message"]["content"], choice.get("finish_reason"), result.get("usage")
        )

    def chat_stream(self, prompt: str, system: str | None = None) -> Iterator[str]:
        """Yields text deltas. Also works with the official OpenAI SDK:
        OpenAI(base_url=f"{base}/v1", api_key="unused")."""
        import json

        messages = ([{"role": "system", "content": system}] if system else []) + [
            {"role": "user", "content": prompt}
        ]
        logger.info("POST /v1/chat/completions (stream)")
        with self._stream(
            "POST", "/v1/chat/completions", json={"messages": messages, "stream": True}
        ) as response:
            for line in response.iter_lines():
                if not line.startswith("data: "):
                    continue
                payload = line[6:]
                if payload == "[DONE]":
                    return
                chunk = json.loads(payload)
                if "error" in chunk:
                    # In-band after the 200: the frame has no status, so take
                    # the one the phone uses for this code.
                    code = chunk["error"]["code"]
                    raise SidecarError(
                        ERROR_STATUS.get(code, 500), code, chunk["error"]["message"]
                    )
                delta = chunk["choices"][0]["delta"].get("content")
                if delta:
                    yield delta

    # ----------------------------------------------------------------- audio

    def speak(
        self,
        text: str,
        out: str | Path,
        voice: str | None = None,
        rate: float | None = None,
        pitch: float | None = None,
    ) -> Path:
        """`rate`: speaking rate 0–1 (phone default ≈ 0.5). `pitch`: multiplier
        0.5–2 (default 1). The phone clamps both."""
        result = self._post_json(
            "/v1/speech/speak",
            _options(text=text, voice=voice, rate=rate, pitch=pitch),
        )
        out_path = Path(out)
        out_path.write_bytes(base64.b64decode(result["data_base64"]))
        return out_path

    def voices(self) -> list[dict]:
        return self._get("/v1/speech/voices")["voices"]

    def transcribe(
        self, audio: str | Path, locale: str = "en-US", download: bool | None = None
    ) -> dict:
        """`download=True` lets the phone fetch a missing locale model first;
        without it a missing model answers 503. A large model can take longer
        than the phone's 120 s request limit (504 `timeout`): install it from
        the app instead."""
        return self._post_file(
            "/v1/speech/transcribe",
            audio,
            "audio/wav",
            _options(locale=locale, download=download),
        )

    def transcribe_locales(self) -> dict:
        """`{"supported": [...], "installed": [...]}` transcription language models."""
        return self._get("/v1/speech/transcribe/locales")

    def classify_sound(
        self, audio: str | Path, window: float | None = None, top_k: int | None = None
    ) -> dict:
        """`window`: seconds per analysis window, 0.5–15 (phone default 1.5,
        50% overlap). `top_k`: labels per window and in `top`, 1–20 (default 5).
        The phone clamps both."""
        return self._post_file(
            "/v1/sound/classify", audio, "audio/wav", _options(window=window, top_k=top_k)
        )

    def sound_labels(self) -> list[str]:
        """All ~300 class labels the sound classifier can emit."""
        return self._get("/v1/sound/labels")["labels"]

    def shazam(self, audio: str | Path) -> dict:
        return self._post_file("/v1/shazam/match", audio, "audio/wav")

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> "SidecarClient":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()
