"""A slow phone and a non-JSON answer reach the model as a ToolError that says
what happened, not as 'could not reach' or a parser trace."""

from __future__ import annotations

import httpx
import pytest
from fastmcp.exceptions import ToolError

from sidecar_ml_mcp.connection import Connection


def _connection(handler) -> Connection:
    async def sleep(_: float) -> None:
        return None

    return Connection(
        base_url="http://phone.test",
        transport=httpx.MockTransport(handler),
        sleep=sleep,
    )


async def test_a_read_timeout_says_the_phone_is_slow_not_unreachable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    with pytest.raises(ToolError) as caught:
        await _connection(handler).get("/v1/capabilities")
    # Before, it said "Could not reach a Sidecar ML phone".
    assert "did not answer in time" in str(caught.value)
    assert "Could not reach" not in str(caught.value)


async def test_a_non_json_success_is_a_tool_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>captive portal</html>")

    # Before, a bare ValueError (JSONDecodeError) escaped.
    with pytest.raises(ToolError, match="not with JSON"):
        await _connection(handler).get("/v1/capabilities")
