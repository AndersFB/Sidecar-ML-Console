"""Image generation and the phone's on-device chat model."""

from __future__ import annotations

import base64
from pathlib import PurePath

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.utilities.types import Image

from ..media import check_base64_body, resolve_media, save_bytes
from ..state import get_connection

ROUTES = {
    "generate_image": "POST /v1/images/generations",
    "stylize_photo": "POST /v1/images/stylize",
    "list_image_styles": "GET /v1/images/styles",
    "phone_chat": "POST /v1/chat/completions",
    "list_models": "GET /v1/models",
}


def numbered_path(path: str, number: int) -> str:
    """`out.png` → `out-2.png`; only the file name's extension counts, so a
    dotted folder (`/tmp/a.b/img`) stays intact."""
    pure = PurePath(path)
    return str(pure.with_name(f"{pure.stem}-{number}{pure.suffix}"))


def _image_blocks(result: dict, save_path: str | None, meta: dict) -> list:
    """Image content blocks plus a compact summary.

    Shared by the text and photo paths, which return the identical
    OpenAI-shaped `{"data": [{"b64_json": …}]}` envelope.
    """
    blocks: list = []
    saved: list[str] = []
    items = result.get("data", [])
    for index, item in enumerate(items):
        try:
            data = base64.b64decode(item["b64_json"])
        except (KeyError, ValueError) as exc:
            raise ToolError(f"Malformed image in the response: {exc}") from exc
        blocks.append(Image(data=data, format="png"))
        if save_path:
            target = save_path
            if len(items) > 1:
                target = numbered_path(save_path, index + 1)
            saved.append(save_bytes(data, target))
    summary: dict = {"count": len(blocks)}
    summary.update({key: value for key, value in meta.items() if value is not None})
    if saved:
        summary["saved_to"] = saved
    blocks.append(summary)
    return blocks


def _check_n(n: int) -> None:
    if not 1 <= n <= 4:
        raise ToolError(f"'n' must be between 1 and 4; got {n}.")


def register(mcp: FastMCP) -> None:
    @mcp.tool(tags={"image-gen"}, output_schema=None)
    async def generate_image(
        prompt: str,
        n: int = 1,
        style: str | None = None,
        save_path: str | None = None,
    ) -> list:
        """Generate images from a text prompt using the phone's Image Playground.

        Requires Apple Intelligence, and the app must be in the foreground.

        Args:
            prompt: What to draw.
            n: How many images to generate, 1-4 (the phone rejects anything else).
            style: A style from list_image_styles, e.g. "illustration",
                "animation", "sketch". Device-dependent.
            save_path: Optional path to write the image to. With n > 1 every
                image gets a numeric suffix (out-1.png, out-2.png, ...).
        """
        _check_n(n)
        phone = get_connection()
        await phone.require(ROUTES["generate_image"])
        result = await phone.post_json(
            "/v1/images/generations", {"prompt": prompt, "n": n, "style": style}
        )
        return _image_blocks(result, save_path, {"prompt": prompt, "style": style})

    @mcp.tool(tags={"image-gen"}, output_schema=None)
    async def stylize_photo(
        image: str,
        prompt: str | None = None,
        n: int = 1,
        style: str | None = None,
        save_path: str | None = None,
    ) -> list:
        """Restyle a photo of a person — an illustrated or animated version of them.

        Requires Apple Intelligence, and the app must be in the foreground.

        This is the generative counterpart to transform_face: that tool edits
        the real photograph with precise controls, this one hands the whole
        image to a model. Photo-specific rejections live here — a face too
        small, an unsupported input image, or a concept that needs a person in
        frame all come back as errors naming the problem.

        Args:
            image: A local file path, an http(s) URL, or base64-encoded image data.
            prompt: Optional text concept layered on top of the photo.
            n: How many images to generate, 1-4 (the phone rejects anything else).
            style: A style from list_image_styles, e.g. "illustration".
            save_path: Optional path to write the image to. With n > 1 every
                image gets a numeric suffix (out-1.png, out-2.png, ...).
        """
        _check_n(n)
        phone = get_connection()
        await phone.require(ROUTES["stylize_photo"])
        data, _ = await resolve_media(image, "image")
        check_base64_body(len(data))
        result = await phone.post_json(
            "/v1/images/stylize",
            {
                "image_base64": base64.b64encode(data).decode(),
                "prompt": prompt,
                "n": n,
                "style": style,
            },
        )
        return _image_blocks(result, save_path, {"prompt": prompt, "style": style})

    @mcp.tool(tags={"image-gen"}, annotations={"readOnlyHint": True})
    async def list_image_styles() -> dict:
        """List the image-generation styles this phone supports."""
        phone = get_connection()
        await phone.require(ROUTES["list_image_styles"])
        return await phone.get("/v1/images/styles")

    @mcp.tool(tags={"chat"}, annotations={"readOnlyHint": True})
    async def phone_chat(
        prompt: str | None = None,
        messages: list[dict] | None = None,
        system: str | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
        json_schema: dict | None = None,
    ) -> dict:
        """Run a prompt against the phone's small on-device language model.

        This is Apple Intelligence's ~3B model. It is far weaker than a frontier
        model, so use it only when the point is that generation stays on the
        device (privacy, offline), or to verify the phone's LLM works — not as a
        general reasoning aid.

        Args:
            prompt: A single user prompt. Use this or messages, not both.
            messages: Full chat history as [{"role": "user", "content": "..."}].
                Roles: system (or developer), user, assistant; the final
                message must be a user message and not blank.
            system: Optional system prompt, prepended when using prompt.
            temperature: Sampling temperature, 0–2 (outside → 400).
            max_tokens: Maximum tokens to generate, at least 1 (0 or less → 400).
            json_schema: A JSON Schema object to enforce structured output.
                Supports object/string/number/integer/boolean, string
                enum/const, and array. $ref (pydantic nested models),
                anyOf/oneOf/allOf (e.g. Optional[X]), not, a non-string const
                and a list of types such as ["string", "null"] answer 400.
        """
        if not prompt and not messages:
            raise ToolError("Pass either prompt or messages.")
        if prompt and messages:
            raise ToolError("Pass either prompt or messages, not both.")
        phone = get_connection()
        await phone.require(ROUTES["phone_chat"])

        if messages is None:
            messages = ([{"role": "system", "content": system}] if system else []) + [
                {"role": "user", "content": prompt}
            ]
        body: dict = {
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if json_schema:
            body["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "response", "schema": json_schema},
            }
        result = await phone.post_json("/v1/chat/completions", body)
        try:
            choice = result["choices"][0]
        except (KeyError, IndexError) as exc:
            raise ToolError(f"Unexpected chat response from the phone: {exc}") from exc
        return {
            "content": choice.get("message", {}).get("content", ""),
            "finish_reason": choice.get("finish_reason"),
            "usage": result.get("usage"),
        }

    @mcp.tool(tags={"chat"}, annotations={"readOnlyHint": True})
    async def list_models() -> dict:
        """List chat models the phone exposes (OpenAI-style).

        An empty list means the on-device LLM is unavailable on this device.
        """
        phone = get_connection()
        await phone.require(ROUTES["list_models"])
        return await phone.get("/v1/models")
