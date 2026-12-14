"""Ninth-pass fixes: CLI tag filters survive gating; numbered save paths."""

from __future__ import annotations

import httpx
from fastmcp import FastMCP

from sidecar_ml_mcp import gating
from sidecar_ml_mcp.connection import Connection
from sidecar_ml_mcp.tools.generation import numbered_path


def test_hidden_by_tags() -> None:
    tools = {"a": {"text"}, "b": {"vision"}, "c": {"connection"}}
    assert gating.hidden_by_tags(tools, {"text"}, None) == {"b"}
    assert gating.hidden_by_tags(tools, None, {"text"}) == {"a"}
    assert gating.hidden_by_tags(tools, None, {"connection"}) == set()


async def test_gating_does_not_bring_back_tag_filtered_tools(monkeypatch) -> None:
    mcp = FastMCP("t")

    @mcp.tool(tags={"text"})
    def a() -> int:
        return 1

    @mcp.tool(tags={"vision"})
    def b() -> int:
        return 2

    monkeypatch.setattr(gating, "tool_routes", lambda: {"a": "POST /a", "b": "POST /b"})
    monkeypatch.setattr(gating, "CLI_HIDDEN", {"b"})
    mcp.disable(names={"b"})

    def phone(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[
            {"id": "x", "available": True, "endpoints": ["POST /a", "POST /b"]}
        ])

    async def sleep(_: float) -> None:
        return None

    connection = Connection(base_url="http://phone.test", transport=httpx.MockTransport(phone), sleep=sleep)
    await gating.apply(mcp, connection)
    # Before, apply enabled every available tool by name, undoing --include-tags.
    assert sorted(t.name for t in await mcp.list_tools()) == ["a"]


def test_numbered_path() -> None:
    assert numbered_path("out.png", 2) == "out-2.png"
    assert numbered_path("/tmp/a.b/img", 1) == "/tmp/a.b/img-1"
    assert numbered_path("/tmp/a.b/img.jpg", 3) == "/tmp/a.b/img-3.jpg"
