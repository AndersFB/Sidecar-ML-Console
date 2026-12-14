"""Offline tests for fastapi_proxy.py's transform routes — no phone needed.

    python -m unittest test_proxy        # from examples/python/

The proxy's upstream client is swapped for an `httpx.MockTransport`, so these
pin what the proxy forwards to the phone.
"""

from __future__ import annotations

import base64
import json
import unittest

import httpx
from fastapi.testclient import TestClient
from loguru import logger

import fastapi_proxy

logger.disable("fastapi_proxy")

WAV = base64.b64encode(b"RIFF").decode()


class ProxyTransformTest(unittest.TestCase):
    def setUp(self) -> None:
        self.sent: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            self.sent.append(request)
            if request.url.path == "/v1/face/transform":
                return httpx.Response(200, json={"faces": 1, "result": {
                    "content_type": "image/png", "data_base64": WAV}})
            return httpx.Response(200, json={"content_type": "audio/wav", "data_base64": WAV})

        self.original = fastapi_proxy.phone
        fastapi_proxy.phone = httpx.AsyncClient(
            base_url="http://phone.test", transport=httpx.MockTransport(handler)
        )
        self.client = TestClient(fastapi_proxy.app)  # no `with`: skip the lifespan

    def tearDown(self) -> None:
        fastapi_proxy.phone = self.original

    def test_document_format_jpg_reaches_the_phone(self) -> None:
        # The phone takes jpeg/jpg in any case; a Literal["png","jpeg"] made it a 422 here.
        for fmt in ("jpg", "JPEG"):
            response = self.client.post(
                f"/v1/vision/document?format={fmt}",
                files={"file": ("doc.jpg", b"\xff\xd8", "image/jpeg")},
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(dict(self.sent[-1].url.params), {"format": fmt})

    def test_a_chat_message_without_content_reaches_the_phone(self) -> None:
        # The phone answers 400 naming the missing content; the proxy must not 422 first.
        response = self.client.post(
            "/v1/chat/completions", json={"messages": [{"role": "user"}]}
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(json.loads(self.sent[-1].content)["messages"], [{"role": "user"}])

    def test_voice_transform_without_parameters_stays_a_raw_upload(self) -> None:
        response = self.client.post(
            "/v1/voice/transform?preset=giant",
            files={"file": ("clip.wav", b"RIFFdata", "audio/wav")},
        )
        self.assertEqual(response.status_code, 200)
        upstream = self.sent[-1]
        self.assertEqual(upstream.headers["content-type"], "audio/wav")
        self.assertEqual(upstream.content, b"RIFFdata")
        self.assertEqual(dict(upstream.url.params), {"preset": "giant"})

    def test_voice_transform_parameters_switch_to_the_json_body(self) -> None:
        response = self.client.post(
            "/v1/voice/transform?pitch_cents=-200",
            files={"file": ("clip.wav", b"RIFFdata", "audio/wav")},
            data={"parameters": json.dumps({"reverb_preset": "cathedral"})},
        )
        self.assertEqual(response.status_code, 200)
        upstream = self.sent[-1]
        body = json.loads(upstream.content)
        self.assertEqual(body["parameters"], {"reverb_preset": "cathedral"})
        self.assertEqual(base64.b64decode(body["audio_base64"]), b"RIFFdata")
        self.assertEqual(dict(upstream.url.params), {"pitch_cents": "-200.0"})

    def test_face_transform_parameters_switch_to_the_json_body(self) -> None:
        response = self.client.post(
            "/v1/face/transform?format=jpeg",
            files={"file": ("p.png", b"\x89PNG", "image/png")},
            data={"parameters": json.dumps({"mask_feather": 0.4})},
        )
        self.assertEqual(response.status_code, 200)
        upstream = self.sent[-1]
        body = json.loads(upstream.content)
        self.assertEqual(body["parameters"], {"mask_feather": 0.4})
        self.assertIn("image_base64", body)
        self.assertEqual(dict(upstream.url.params), {"format": "jpeg"})

    def test_bad_parameters_are_rejected_before_reaching_the_phone(self) -> None:
        for bad in ("{not json", "[1, 2]"):
            response = self.client.post(
                "/v1/face/transform",
                files={"file": ("p.png", b"\x89PNG", "image/png")},
                data={"parameters": bad},
            )
            self.assertEqual(response.status_code, 400)
        self.assertEqual(self.sent, [])


class ProxyErrorRelayTest(unittest.TestCase):
    """A phone error keeps the headers a client acts on, not just status + body."""

    ERRORS = {
        "/v1/models": (429, "busy", {"Retry-After": "5"}),
        "/v1/capabilities": (401, "unauthorized", {"WWW-Authenticate": "Bearer"}),
        "/health": (405, "method_not_allowed", {"Allow": "GET, HEAD"}),
    }

    def setUp(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            status, code, headers = self.ERRORS[request.url.path]
            return httpx.Response(
                status,
                headers=headers,
                json={"error": {"code": code, "message": code, "type": "x"}},
            )

        self.original = fastapi_proxy.phone
        fastapi_proxy.phone = httpx.AsyncClient(
            base_url="http://phone.test", transport=httpx.MockTransport(handler)
        )
        self.client = TestClient(fastapi_proxy.app)

    def tearDown(self) -> None:
        fastapi_proxy.phone = self.original

    def test_error_headers_are_relayed(self) -> None:
        for path, (status, code, headers) in self.ERRORS.items():
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.json()["error"]["code"], code)
                for name, value in headers.items():
                    self.assertEqual(response.headers.get(name), value)

    def test_streaming_chat_error_keeps_retry_after(self) -> None:
        self.ERRORS = {"/v1/chat/completions": (429, "busy", {"Retry-After": "5"})}
        response = self.client.post(
            "/v1/chat/completions",
            json={"messages": [{"role": "user", "content": "hi"}], "stream": True},
        )
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers.get("retry-after"), "5")


class ProxyUpstreamTest(unittest.TestCase):
    def setUp(self) -> None:
        self.original = fastapi_proxy.phone
        self.client = TestClient(fastapi_proxy.app, raise_server_exceptions=False)

    def tearDown(self) -> None:
        fastapi_proxy.phone = self.original

    def use(self, handler) -> None:
        fastapi_proxy.phone = httpx.AsyncClient(
            base_url="http://phone.test", transport=httpx.MockTransport(handler)
        )

    def test_an_unreachable_phone_is_a_502_error_envelope(self) -> None:
        # Before: only PhoneError was handled, so a connect error was a bare 500.
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("no route to host", request=request)

        self.use(handler)
        response = self.client.get("/v1/capabilities")
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()["error"]["code"], "upstream_unreachable")

    def test_a_phone_timeout_is_a_504(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ReadTimeout("slow", request=request)

        self.use(handler)
        response = self.client.get("/v1/capabilities")
        self.assertEqual(response.status_code, 504)
        self.assertEqual(response.json()["error"]["type"], "timeout_error")

    def test_a_broadcast_relay_closes_the_phone_stream_after_a_read_error(self) -> None:
        # Before: closed only by a background task, which doesn't run when the
        # stream fails mid-way, so the phone's broadcast slot stayed taken.
        closed: list[bool] = []

        class Frames(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b"--frame\r\n"
                raise httpx.ReadError("phone went away")

            async def aclose(self) -> None:
                closed.append(True)

        self.use(lambda request: httpx.Response(
            200, headers={"content-type": "multipart/x-mixed-replace; boundary=frame"}, stream=Frames()))
        try:
            self.client.get("/v1/face/broadcast")
        except Exception:
            pass
        self.assertEqual(closed, [True])




class ProxyValidationEnvelopeTest(unittest.TestCase):
    """A body FastAPI rejects answers the phone's 400 envelope, not a 422."""

    def setUp(self) -> None:
        self.sent: list[httpx.Request] = []
        self.original = fastapi_proxy.phone
        fastapi_proxy.phone = httpx.AsyncClient(
            base_url="http://phone.test",
            transport=httpx.MockTransport(lambda r: self.sent.append(r) or httpx.Response(200, json={})),
        )
        self.client = TestClient(fastapi_proxy.app)

    def tearDown(self) -> None:
        fastapi_proxy.phone = self.original

    def test_a_bad_chat_role_is_a_400_bad_request_envelope(self) -> None:
        response = self.client.post(
            "/v1/chat/completions", json={"messages": [{"role": "robot", "content": "hi"}]}
        )
        self.assertEqual(response.status_code, 400)
        error = response.json()["error"]
        self.assertEqual(error["code"], "bad_request")
        self.assertEqual(error["type"], "invalid_request_error")
        self.assertIn("'messages.0.role'", error["message"])
        self.assertEqual(self.sent, [])


class ClientTimeoutTest(unittest.TestCase):
    def test_connecting_gives_up_after_10_s(self) -> None:
        import client as client_module

        phone = client_module.SidecarClient("http://phone.test")
        self.assertEqual(phone._client.timeout.connect, 10.0)
        self.assertEqual(phone._client.timeout.read, 180.0)
        phone.close()


if __name__ == "__main__":
    unittest.main()
