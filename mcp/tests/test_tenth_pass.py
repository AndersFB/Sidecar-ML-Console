from __future__ import annotations

import pytest
from fastmcp.exceptions import ToolError

from sidecar_ml_mcp.media import MAX_BYTES, check_base64_body, sniff_content_type


def test_base64_json_body_is_checked_at_about_37_mb() -> None:
    # Before, only the raw 50 MB cap was checked: a 40 MB file went out and
    # came back as a 413 naming the 50 MB cap.
    check_base64_body(30 * 1_048_576)
    with pytest.raises(ToolError, match="adds a third"):
        check_base64_body(40 * 1_048_576)
    # Two images share one body (compare_images).
    with pytest.raises(ToolError):
        check_base64_body(20 * 1_048_576, 20 * 1_048_576)
    assert 4 * (37 * 1_048_576 // 3) < MAX_BYTES


@pytest.mark.parametrize("second", [0xF0, 0xF1, 0xF8, 0xF9])
def test_adts_aac_sniffed_like_the_phone(second: int) -> None:
    assert sniff_content_type(bytes([0xFF, second, 0x50, 0x80]) + bytes(12)) == "audio/aac"


def test_mp3_frames_still_mp3() -> None:
    assert sniff_content_type(bytes([0xFF, 0xFB, 0x90, 0x64]) + bytes(12)) == "audio/mpeg"


# ---- eleventh pass: sidecar_connect verifies before switching ----

import httpx

from sidecar_ml_mcp.connection import Connection


def _phone(token_ok: str | None):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/capabilities":
            sent = request.headers.get("authorization")
            if token_ok is not None and sent != f"Bearer {token_ok}":
                return httpx.Response(401, json={"error": {
                    "code": "unauthorized", "message": "Missing or invalid bearer token.",
                    "type": "authentication_error"}})
            return httpx.Response(200, json={"capabilities": []})
        return httpx.Response(200, json={"status": "ok"})
    return httpx.MockTransport(handler)


async def test_a_wrong_token_does_not_switch_the_phone() -> None:
    connection = Connection(base_url="http://old.test", token="good", transport=_phone("good"))
    with pytest.raises(ToolError):
        await connection.reconnect("http://new.test", "wrong")
    assert connection.base_url == "http://old.test"
    assert connection.token == "good"
    # The old client still works.
    assert await connection.get("/v1/capabilities") == {"capabilities": []}
    await connection.aclose()


async def test_a_good_token_switches() -> None:
    connection = Connection(base_url="http://old.test", transport=_phone("t"))
    await connection.reconnect("http://new.test/", "t")
    assert connection.base_url == "http://new.test"
    assert connection.token == "t"
    await connection.aclose()


def test_unknown_cli_tags_are_reported() -> None:
    from sidecar_ml_mcp import gating

    tools = {"ocr": {"vision"}, "speak": {"speech"}, "sidecar_status": {"connection"}}
    assert gating.unknown_tags(tools, {"vison", "speech"}) == {"vison"}
    assert gating.unknown_tags(tools, set()) == set()


def test_too_many_connections_reads_as_retryable() -> None:
    message = Connection._explain(503, "too_many_connections", "The server has too many open connections.")
    assert "retry" in message
    assert "cannot run this" not in message
