"""The MCP resends a request once after the phone's `429 busy`."""

from __future__ import annotations

import httpx
import pytest
from fastmcp.exceptions import ToolError

from sidecar_ml_mcp.connection import Connection


def _busy(retry_after: str | None = "3") -> httpx.Response:
    headers = {"Retry-After": retry_after} if retry_after is not None else {}
    return httpx.Response(
        429, headers=headers,
        json={"error": {"code": "busy", "message": "Another request is running."}},
    )


def _ok() -> httpx.Response:
    return httpx.Response(200, json={"status": "ok"})


class Phone:
    """Answers each request with the next canned response, recording requests."""

    def __init__(self, *responses: httpx.Response) -> None:
        self.responses = list(responses)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.responses.pop(0)


@pytest.fixture
def waits() -> list[float]:
    return []


def _connection(phone: Phone, waits: list[float]) -> Connection:
    async def sleep(seconds: float) -> None:
        waits.append(seconds)

    return Connection(
        base_url="http://phone.test",
        transport=httpx.MockTransport(phone),
        sleep=sleep,
    )


async def test_busy_is_retried_once_after_retry_after(waits):
    phone = Phone(_busy("3"), _ok())
    connection = _connection(phone, waits)
    assert await connection.get("/v1/health") == {"status": "ok"}
    assert waits == [3.0]
    assert len(phone.requests) == 2
    await connection.aclose()


async def test_retry_resends_the_same_body(waits):
    phone = Phone(_busy("1"), _ok())
    connection = _connection(phone, waits)
    await connection.post_raw("/v1/vision/ocr", b"\x89PNG-bytes", "image/png", {"fast": True})
    first, second = phone.requests
    assert (first.method, first.url, first.content, first.headers["content-type"]) == (
        second.method, second.url, second.content, second.headers["content-type"]
    )
    await connection.aclose()


async def test_second_busy_reaches_the_agent(waits):
    phone = Phone(_busy(), _busy(), _ok())
    connection = _connection(phone, waits)
    with pytest.raises(ToolError, match="busy"):
        await connection.post_json("/v1/nlp/sentiment", {"text": "hi"})
    assert len(phone.requests) == 2
    assert waits == [3.0]
    await connection.aclose()


@pytest.mark.parametrize(
    ("header", "expected"),
    [(None, 5.0), ("soon", 5.0), ("-4", 5.0), ("nan", 5.0), ("600", 10.0), ("0", 0.0)],
)
async def test_wait_defaults_to_5_s_and_is_capped_at_10_s(waits, header, expected):
    connection = _connection(Phone(_busy(header), _ok()), waits)
    await connection.get("/v1/health")
    assert waits == [expected]
    await connection.aclose()


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(503, json={"error": {"code": "capability_unavailable", "message": "x"}}),
        httpx.Response(429, text="rate limited by a proxy"),
    ],
)
async def test_other_errors_are_not_retried(waits, response):
    phone = Phone(response, _ok())
    connection = _connection(phone, waits)
    with pytest.raises(ToolError):
        await connection.get("/v1/health")
    assert len(phone.requests) == 1
    assert waits == []
    await connection.aclose()
