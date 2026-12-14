"""Offline tests for client.py — no phone, no extra packages.

    python -m unittest test_client        # from examples/python/

Every request goes to an `httpx.MockTransport` that records it and answers
with a canned body, so these pin what goes on the wire (query vs JSON field)
for each option.
"""

from __future__ import annotations

import base64
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import httpx
from loguru import logger

from client import ChatAnswer, SidecarClient, SidecarError, entity_text

logger.disable("client")

WAV = base64.b64encode(b"RIFF").decode()
ENVELOPE = {"content_type": "audio/wav", "data_base64": WAV}


class Recorder:
    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if path == "/v1/chat/completions":
            return httpx.Response(200, json={
                "choices": [{"index": 0, "finish_reason": "length",
                             "message": {"role": "assistant", "content": "Hi there"}}],
                "usage": {"prompt_tokens": 2, "completion_tokens": 2,
                          "total_tokens": 4, "estimated": True},
            })
        if path == "/v1/face/transform":
            return httpx.Response(200, json={"faces": 1, "result": {
                "content_type": "image/png", "data_base64": WAV}})
        if path == "/v1/vision/document":
            return httpx.Response(200, json={"detected": True})
        return httpx.Response(200, json={**ENVELOPE, "text": ""})

    @property
    def last(self) -> httpx.Request:
        return self.requests[-1]

    @property
    def query(self) -> dict:
        return dict(self.last.url.params)

    @property
    def body(self) -> dict:
        return json.loads(self.last.content)


class ClientOptionsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.recorder = Recorder()
        self.phone = SidecarClient("http://phone.test")
        self.phone._client = httpx.Client(
            base_url="http://phone.test", transport=httpx.MockTransport(self.recorder)
        )
        self.tmp = tempfile.TemporaryDirectory()
        self.media = Path(self.tmp.name) / "in.bin"
        self.media.write_bytes(b"\x89PNG fake")
        self.out = Path(self.tmp.name) / "out.bin"

    def tearDown(self) -> None:
        self.phone.close()
        self.tmp.cleanup()

    # Unset options must not be sent, so the phone's own defaults apply.
    def test_defaults_send_no_new_options(self) -> None:
        self.phone.ocr(self.media)
        self.assertEqual(self.recorder.query, {})
        self.phone.barcodes(self.media)
        self.assertEqual(self.recorder.query, {})
        self.phone.classify_sound(self.media)
        self.assertEqual(self.recorder.query, {})
        self.phone.remove_background(self.media, self.out)
        self.assertEqual(self.recorder.query, {})
        self.phone.transcribe(self.media)
        self.assertEqual(self.recorder.query, {"locale": "en-US"})
        self.phone.scan_document(self.media)
        self.assertEqual(self.recorder.query, {"format": "png"})
        self.phone.speak("hi", self.out)
        self.assertEqual(self.recorder.body, {"text": "hi"})

    def test_ocr_level_and_correction_are_query(self) -> None:
        self.phone.ocr(self.media, level="fast", correction=False)
        self.assertEqual(self.recorder.query, {"level": "fast", "correction": "false"})

    def test_barcode_symbologies_accept_a_list_or_a_string(self) -> None:
        self.phone.barcodes(self.media, symbologies=["qr", "ean13"])
        self.assertEqual(self.recorder.query, {"symbologies": "qr,ean13"})
        self.phone.barcodes(self.media, symbologies="code128")
        self.assertEqual(self.recorder.query, {"symbologies": "code128"})

    def test_sound_window_and_top_k_are_query(self) -> None:
        self.phone.classify_sound(self.media, window=2.5, top_k=3)
        self.assertEqual(self.recorder.query, {"window": "2.5", "top_k": "3"})

    def test_speak_rate_and_pitch_are_json_fields(self) -> None:
        self.phone.speak("hi", self.out, rate=0.3, pitch=1.5)
        self.assertEqual(self.recorder.body, {"text": "hi", "rate": 0.3, "pitch": 1.5})
        self.assertEqual(self.recorder.query, {})

    def test_transcribe_download_is_query(self) -> None:
        self.phone.transcribe(self.media, locale="da", download=True)
        self.assertEqual(self.recorder.query, {"locale": "da", "download": "true"})

    def test_document_correct_is_query(self) -> None:
        self.phone.scan_document(self.media, correct=False)
        self.assertEqual(self.recorder.query, {"format": "png", "correct": "false"})

    def test_background_mode_and_crop_are_query(self) -> None:
        self.phone.remove_background(self.media, self.out, mode="mask", crop=True)
        self.assertEqual(self.recorder.query, {"mode": "mask", "crop": "true"})

    def test_voice_transform_parameters_and_overrides(self) -> None:
        self.phone.voice_transform(
            self.media, preset="giant",
            parameters={"reverb_preset": "cathedral"}, overrides={"pitch_cents": -200},
        )
        self.assertEqual(self.recorder.body["preset"], "giant")
        self.assertEqual(self.recorder.body["parameters"], {"reverb_preset": "cathedral"})
        self.assertEqual(self.recorder.query, {"pitch_cents": "-200"})

    def test_empty_parameters_are_sent_because_they_replace_the_preset(self) -> None:
        self.phone.face_transform(self.media, preset="cartoon", parameters={})
        self.assertEqual(self.recorder.body["parameters"], {})
        self.phone.voice_transform(self.media, preset="giant", parameters={})
        self.assertEqual(self.recorder.body["parameters"], {})

    def test_classify_min_confidence_is_query(self) -> None:
        self.phone.classify(self.media, top_k=3, min_confidence=0.2)
        self.assertEqual(self.recorder.query, {"top_k": "3", "min_confidence": "0.2"})
        self.phone.classify(self.media)
        self.assertEqual(self.recorder.query, {"top_k": "10"})

    def test_face_transform_parameters_and_overrides(self) -> None:
        self.phone.face_transform(
            self.media, parameters={"mask_feather": 0.4}, overrides={"eye_size": 0.5},
        )
        self.assertEqual(self.recorder.body["parameters"], {"mask_feather": 0.4})
        self.assertEqual(self.recorder.query, {"eye_size": "0.5", "format": "png"})

    def test_chat_returns_a_str_carrying_finish_reason(self) -> None:
        answer = self.phone.chat("hello", max_tokens=2)
        self.assertIsInstance(answer, str)
        self.assertIsInstance(answer, ChatAnswer)
        self.assertEqual(answer, "Hi there")
        self.assertEqual(answer.upper(), "HI THERE")
        self.assertEqual(answer.finish_reason, "length")
        self.assertEqual(answer.usage["total_tokens"], 4)
        self.assertEqual(self.recorder.body["max_tokens"], 2)

    def test_chat_omits_an_unset_max_tokens(self) -> None:
        self.phone.chat("hello")
        self.assertNotIn("max_tokens", self.recorder.body)


class EntityTextTest(unittest.TestCase):
    def test_ascii(self) -> None:
        text = "I loved Copenhagen last summer."
        self.assertEqual(entity_text(text, {"start": 8, "end": 18}), "Copenhagen")

    def test_emoji_before_the_entity_counts_as_two_units(self) -> None:
        text = "😀 Anders went to Paris"
        # 😀 is one code point but two UTF-16 units, so Python indices drift.
        self.assertEqual(entity_text(text, {"start": 3, "end": 9}), "Anders")
        self.assertEqual(entity_text(text, {"start": 18, "end": 23}), "Paris")
        self.assertNotEqual(text[3:9], "Anders")

    def test_flag_counts_as_four_units(self) -> None:
        text = "🇩🇰 Aarhus"
        self.assertEqual(entity_text(text, {"start": 5, "end": 11}), "Aarhus")

    def test_combining_characters_stay_attached(self) -> None:
        text = "René met Zoë in Malmö"
        self.assertEqual(entity_text(text, {"start": 0, "end": 5}), "René")
        self.assertEqual(entity_text(text, {"start": 10, "end": 14}), "Zoë")
        self.assertEqual(entity_text(text, {"start": 18, "end": 24}), "Malmö")

    def test_out_of_range_and_split_surrogates_raise(self) -> None:
        with self.assertRaises(ValueError):
            entity_text("abc", {"start": 1, "end": 9})
        with self.assertRaises(ValueError):
            entity_text("😀x", {"start": 1, "end": 3})


def _client(handler, retries: int = 0) -> SidecarClient:
    phone = SidecarClient("http://phone.test", retries=retries)
    phone._client = httpx.Client(
        base_url="http://phone.test", transport=httpx.MockTransport(handler)
    )
    return phone


def _envelope(code: str) -> dict:
    return {"error": {"code": code, "message": f"{code} message", "type": "x"}}


class SidecarErrorTest(unittest.TestCase):
    def test_positional_construction_still_works(self) -> None:
        error = SidecarError(429, "busy", "later")
        self.assertEqual((error.status, error.code, error.message), (429, "busy", "later"))
        self.assertEqual(str(error), "[429 busy] later")
        self.assertIsNone(error.retry_after)
        self.assertIsNone(error.allow)
        self.assertEqual(len(error.headers), 0)

    def test_busy_carries_retry_after(self) -> None:
        phone = _client(lambda _: httpx.Response(
            429, headers={"Retry-After": "5"}, json=_envelope("busy")))
        with self.assertRaises(SidecarError) as caught:
            phone.health()
        self.assertEqual((caught.exception.status, caught.exception.code), (429, "busy"))
        self.assertEqual(caught.exception.retry_after, 5.0)
        self.assertEqual(caught.exception.headers["retry-after"], "5")

    def test_method_not_allowed_carries_allow(self) -> None:
        phone = _client(lambda _: httpx.Response(
            405, headers={"Allow": "GET, HEAD"}, json=_envelope("method_not_allowed")))
        with self.assertRaises(SidecarError) as caught:
            phone.health()
        self.assertEqual(caught.exception.allow, ["GET", "HEAD"])

    def test_unauthorized_keeps_www_authenticate(self) -> None:
        challenge = 'Bearer realm="Sidecar ML"'
        phone = _client(lambda _: httpx.Response(
            401, headers={"WWW-Authenticate": challenge}, json=_envelope("unauthorized")))
        with self.assertRaises(SidecarError) as caught:
            phone.health()
        self.assertEqual(caught.exception.headers["www-authenticate"], challenge)

    def test_non_json_error_body_is_a_sidecar_error(self) -> None:
        phone = _client(lambda _: httpx.Response(502, text="<html>Bad Gateway</html>"))
        with self.assertRaises(SidecarError) as caught:
            phone.health()
        self.assertEqual(caught.exception.status, 502)
        self.assertEqual(caught.exception.code, "http_502")
        self.assertEqual(caught.exception.message, "<html>Bad Gateway</html>")

    def test_non_json_success_body_is_a_sidecar_error(self) -> None:
        # A captive portal answers 200 with HTML: before, a bare JSONDecodeError
        # escaped `except SidecarError`.
        phone = _client(lambda _: httpx.Response(200, text="<html>Sign in to Wi-Fi</html>"))
        with self.assertRaises(SidecarError) as caught:
            phone.health()
        self.assertEqual(caught.exception.status, 200)
        self.assertEqual(caught.exception.code, "invalid_response")


class ChatStreamErrorTest(unittest.TestCase):
    def _stream_error(self, code: str) -> SidecarError:
        frames = (
            'data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n'
            f"data: {json.dumps(_envelope(code))}\n\n"
        )
        phone = _client(lambda _: httpx.Response(
            200, headers={"Content-Type": "text/event-stream"}, text=frames))
        with self.assertRaises(SidecarError) as caught:
            list(phone.chat_stream("hi"))
        return caught.exception

    def test_in_band_error_status_follows_the_phone_mapping(self) -> None:
        expected = {
            "busy": 429,
            "timeout": 504,
            "request_timeout": 408,
            "context_length_exceeded": 400,
            "content_filter": 400,
            "unsupported_language": 400,
            "bad_request": 400,
            "internal_error": 500,
            "something_new": 500,
        }
        for code, status in expected.items():
            with self.subTest(code=code):
                error = self._stream_error(code)
                self.assertEqual((error.status, error.code), (status, code))


class Script:
    """Answers each request with the next canned response, recording requests."""

    def __init__(self, *responses: httpx.Response) -> None:
        self.responses = list(responses)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.responses.pop(0)


def _busy(retry_after: str | None = "3") -> httpx.Response:
    headers = {"Retry-After": retry_after} if retry_after is not None else {}
    return httpx.Response(429, headers=headers, json=_envelope("busy"))


def _ok() -> httpx.Response:
    return httpx.Response(200, json={"status": "ok"})


SSE = (
    'data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n'
    "data: [DONE]\n\n"
)


@mock.patch("client.time.sleep")
class BusyRetryTest(unittest.TestCase):
    def test_retries_after_retry_after_then_succeeds(self, sleep) -> None:
        script = Script(_busy("3"), _busy("3"), _ok())
        phone = _client(script, retries=2)
        self.assertEqual(phone.health(), {"status": "ok"})
        self.assertEqual(sleep.call_args_list, [mock.call(3.0), mock.call(3.0)])
        self.assertEqual(len(script.requests), 3)

    def test_resends_the_same_body(self, sleep) -> None:
        script = Script(_busy("1"), _ok())
        phone = _client(script, retries=1)
        phone.embed_text("a", "b")
        first, second = script.requests
        self.assertEqual((first.method, first.url, first.content),
                         (second.method, second.url, second.content))

    def test_raises_once_retries_run_out(self, sleep) -> None:
        phone = _client(Script(_busy(), _busy()), retries=1)
        with self.assertRaises(SidecarError) as caught:
            phone.health()
        self.assertEqual((caught.exception.status, caught.exception.code), (429, "busy"))
        self.assertEqual(sleep.call_count, 1)

    def test_no_retry_by_default(self, sleep) -> None:
        script = Script(_busy(), _ok())
        phone = _client(script)
        with self.assertRaises(SidecarError):
            phone.health()
        sleep.assert_not_called()
        self.assertEqual(len(script.requests), 1)

    def test_missing_retry_after_waits_5_s(self, sleep) -> None:
        phone = _client(Script(_busy(None), _ok()), retries=1)
        phone.health()
        sleep.assert_called_once_with(5.0)

    def test_long_retry_after_is_capped(self, sleep) -> None:
        phone = _client(Script(_busy("600"), _ok()), retries=1)
        phone.health()
        sleep.assert_called_once_with(30.0)

    def test_other_errors_are_not_retried(self, sleep) -> None:
        for response in (
            httpx.Response(503, json=_envelope("capability_unavailable")),
            httpx.Response(429, text="rate limited by a proxy"),
        ):
            with self.subTest(status=response.status_code):
                script = Script(response, _ok())
                with self.assertRaises(SidecarError):
                    _client(script, retries=3).health()
                self.assertEqual(len(script.requests), 1)
        sleep.assert_not_called()

    def test_chat_stream_retries_a_busy_before_the_first_byte(self, sleep) -> None:
        stream = httpx.Response(200, headers={"Content-Type": "text/event-stream"}, text=SSE)
        script = Script(_busy("2"), stream)
        phone = _client(script, retries=1)
        self.assertEqual(list(phone.chat_stream("hi")), ["Hi"])
        sleep.assert_called_once_with(2.0)
        self.assertEqual(len(script.requests), 2)

    def test_chat_stream_never_retries_after_bytes_arrived(self, sleep) -> None:
        frames = (
            'data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n'
            f"data: {json.dumps(_envelope('busy'))}\n\n"
        )
        stream = httpx.Response(200, headers={"Content-Type": "text/event-stream"}, text=frames)
        script = Script(stream, _ok())
        phone = _client(script, retries=3)
        received: list[str] = []
        with self.assertRaises(SidecarError) as caught:
            for delta in phone.chat_stream("hi"):
                received.append(delta)
        self.assertEqual(received, ["Hi"])
        self.assertEqual(caught.exception.code, "busy")
        self.assertEqual(len(script.requests), 1)
        sleep.assert_not_called()

    def test_negative_retries_rejected(self, sleep) -> None:
        with self.assertRaises(ValueError):
            SidecarClient("http://phone.test", retries=-1)


class RouteTableTest(unittest.TestCase):
    """Every client method not pinned above: the method and path it calls, and
    where its options go. A renamed route or a field moved between query and
    body fails here instead of on a phone."""

    def setUp(self) -> None:
        self.requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(200, json={
                **ENVELOPE, "styles": [], "data": [], "voices": [], "labels": [],
                "translations": [{"text": "Hallo"}],
            })

        self.phone = SidecarClient("http://phone.test")
        self.phone._client = httpx.Client(
            base_url="http://phone.test", transport=httpx.MockTransport(handler)
        )
        self.tmp = tempfile.TemporaryDirectory()
        self.media = Path(self.tmp.name) / "in.bin"
        self.media.write_bytes(b"\x89PNG fake")

    def tearDown(self) -> None:
        self.phone.close()
        self.tmp.cleanup()

    def test_each_method_calls_its_route(self) -> None:
        m = self.media
        cases = [
            (lambda: self.phone.info(), "GET", "/", {}),
            (lambda: self.phone.capabilities(), "GET", "/v1/capabilities", {}),
            (lambda: self.phone.models(), "GET", "/v1/models", {}),
            (lambda: self.phone.face_presets(), "GET", "/v1/face/presets", {}),
            (lambda: self.phone.voice_presets(), "GET", "/v1/voice/presets", {}),
            (lambda: self.phone.image_styles(), "GET", "/v1/images/styles", {}),
            (lambda: self.phone.voices(), "GET", "/v1/speech/voices", {}),
            (lambda: self.phone.transcribe_locales(), "GET", "/v1/speech/transcribe/locales", {}),
            (lambda: self.phone.sound_labels(), "GET", "/v1/sound/labels", {}),
            (lambda: self.phone.translation_languages("en", "de"), "GET",
             "/v1/translation/languages", {"source": "en", "target": "de"}),
            (lambda: self.phone.feature_print(m), "POST", "/v1/vision/feature-print", {}),
            (lambda: self.phone.faces(m), "POST", "/v1/vision/faces", {}),
            (lambda: self.phone.body_pose(m), "POST", "/v1/vision/body-pose", {}),
            (lambda: self.phone.hand_pose(m, max_hands=3), "POST", "/v1/vision/hand-pose",
             {"max_hands": "3"}),
            (lambda: self.phone.voice_analyze(m), "POST", "/v1/voice/analyze", {}),
            (lambda: self.phone.shazam(m), "POST", "/v1/shazam/match", {}),
            (lambda: self.phone.similarity(m, m), "POST", "/v1/vision/similarity", {}),
            (lambda: self.phone.generate_image("a cat", n=2), "POST", "/v1/images/generations", {}),
            (lambda: self.phone.analyze_text("Hi"), "POST", "/v1/nlp/analyze", {}),
            (lambda: self.phone.text_similarity("a", "b"), "POST", "/v1/nlp/similarity", {}),
            (lambda: self.phone.translate("Hi", target="de"), "POST", "/v1/translation/translate", {}),
        ]
        for call, method, path, query in cases:
            with self.subTest(path=path):
                call()
                sent = self.requests[-1]
                self.assertEqual((sent.method, sent.url.path), (method, path))
                self.assertEqual(dict(sent.url.params), query)

    def test_json_routes_use_the_documented_field_names(self) -> None:
        def body() -> dict:
            return json.loads(self.requests[-1].content)

        self.phone.similarity(self.media, self.media)
        self.assertEqual(set(body()), {"image_a_base64", "image_b_base64"})
        self.phone.text_similarity("a", "b")
        self.assertEqual(body(), {"text_a": "a", "text_b": "b"})
        self.phone.generate_image("a cat", n=2, style="sketch")
        self.assertEqual(body(), {"prompt": "a cat", "n": 2, "style": "sketch"})
        self.phone.translate("Hi", target="de")
        self.assertEqual(body()["target"], "de")
        self.assertEqual(body()["text"], "Hi")

    def test_broadcasts_still_time_out_connecting(self) -> None:
        list(self.phone.face_broadcast())
        timeout = self.requests[-1].extensions["timeout"]
        # Before, timeout=None: no connect timeout either, so an unreachable
        # phone hung until the OS gave up.
        self.assertEqual(timeout["connect"], 10.0)
        self.assertIsNone(timeout["read"])

    def test_stream_urls_use_websocket_schemes(self) -> None:
        # Before, stream_url gave http:// for the WebSocket routes.
        self.assertTrue(self.phone.stream_url("/v1/voice/stream").startswith("ws://phone.test"))
        self.assertTrue(self.phone.stream_url("/v1/face/broadcast").startswith("http://phone.test"))


if __name__ == "__main__":
    unittest.main()
