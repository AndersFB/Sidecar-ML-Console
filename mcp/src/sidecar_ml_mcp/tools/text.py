"""Text tools — NLP analysis, embeddings and offline translation."""

from __future__ import annotations

import json

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from ..media import save_bytes
from ..state import get_connection

ROUTES = {
    "analyze_text": "POST /v1/nlp/analyze",
    "embed_text": "POST /v1/nlp/embed",
    "compare_texts": "POST /v1/nlp/similarity",
    "translate_text": "POST /v1/translation/translate",
    "list_translation_languages": "GET /v1/translation/languages",
}

VALID_FEATURES = {"language", "sentiment", "entities", "tokens"}


def register(mcp: FastMCP) -> None:
    @mcp.tool(tags={"text"}, annotations={"readOnlyHint": True})
    async def analyze_text(text: str, features: list[str] | None = None) -> dict:
        """Detect language, sentiment, named entities and tokens in text.

        Args:
            text: The text to analyse.
            features: Subset of ["language", "sentiment", "entities", "tokens"]
                (case-insensitive; an unknown name or an empty list is rejected).
                Defaults to all four. Narrow it to keep the response small —
                "tokens" returns a lemma and part of speech for every word and
                punctuation mark.
        """
        if features is not None:
            unknown = {f.lower() for f in features} - VALID_FEATURES
            if unknown or not features:
                raise ToolError(
                    f"Unknown or empty features {sorted(unknown)}. Valid: {sorted(VALID_FEATURES)}."
                )
        phone = get_connection()
        await phone.require(ROUTES["analyze_text"])
        return await phone.post_json(
            "/v1/nlp/analyze", {"text": text, "features": features}
        )

    # Not read-only: `save_path` writes a file, and clients may auto-approve
    # read-only tools.
    @mcp.tool(tags={"text"})
    async def embed_text(texts: list[str], save_path: str | None = None) -> dict:
        """Compute sentence embeddings for one or more texts.

        Returns dimensions and a short preview rather than the raw vectors, which
        are not useful as text. Pass save_path to write them all to disk as JSON.

        Args:
            texts: One or more strings to embed, at most 256 per call, each at most
                10 000 characters and 100 000 in total (the phone answers 400
                above any of these; split a larger batch).
            save_path: Optional path to write the full embeddings as JSON.
        """
        if not texts:
            raise ToolError("Pass at least one text to embed.")
        phone = get_connection()
        await phone.require(ROUTES["embed_text"])
        result = await phone.post_json("/v1/nlp/embed", {"texts": list(texts)})
        embeddings = result.get("embeddings", [])
        summary = {
            "count": len(embeddings),
            "dimension": result.get("dimension"),
            "language": result.get("language"),
            "preview": [round(v, 4) for v in (embeddings[0][:8] if embeddings else [])],
            "note": "Full vectors omitted; pass save_path to write them to disk.",
        }
        if save_path:
            summary["saved_to"] = save_bytes(json.dumps(result).encode(), save_path)
            summary.pop("note")
        return summary

    @mcp.tool(tags={"text"}, annotations={"readOnlyHint": True})
    async def compare_texts(text_a: str, text_b: str) -> dict:
        """Measure semantic similarity between two texts.

        Returns cosine similarity (higher is closer) and distance (lower is closer).

        Args:
            text_a: First text, at most 10 000 characters.
            text_b: Text to compare against, at most 10 000 characters.
        """
        phone = get_connection()
        await phone.require(ROUTES["compare_texts"])
        return await phone.post_json(
            "/v1/nlp/similarity", {"text_a": text_a, "text_b": text_b}
        )

    @mcp.tool(tags={"text"}, annotations={"readOnlyHint": True})
    async def translate_text(
        target: str,
        text: str | None = None,
        texts: list[str] | None = None,
        source: str | None = None,
    ) -> dict:
        """Translate text between languages, fully offline on the phone.

        The language pair must be downloaded on the device — check with
        list_translation_languages, which reports pair_status.

        Args:
            target: Target language code, e.g. "de", "fr", "ja". Required; blank,
                unknown or the same as source → 400.
            text: A single string to translate, at most 10 000 characters.
            texts: A batch of strings to translate (up to 100, each at most
                10 000 characters and 100 000 in total). Use instead of text.
            source: Source language code. Omit to auto-detect per text; when all
                texts clearly share one language, a pair that is not downloaded
                fails at once. An empty or whitespace-only value counts as omitted.
        """
        if not text and not texts:
            raise ToolError("Pass either text or texts.")
        if text and texts:
            raise ToolError("Pass either text or texts, not both.")
        phone = get_connection()
        await phone.require(ROUTES["translate_text"])
        body: dict = {"target": target, "source": source}
        if texts:
            body["texts"] = list(texts)
        else:
            body["text"] = text
        result = await phone.post_json("/v1/translation/translate", body)
        translations = [item.get("text", "") for item in result.get("translations", [])]
        return {"translations": translations, "target": target}

    @mcp.tool(tags={"text"}, annotations={"readOnlyHint": True})
    async def list_translation_languages(
        target: str | None = None, source: str | None = None
    ) -> dict:
        """List translation languages, and whether a specific pair is ready.

        Args:
            target: Pass a target language to also get pair_status —
                "installed", "supported" (needs download) or "unsupported".
            source: Source language for the pair check. Only meaningful with target; empty counts as none.
        """
        phone = get_connection()
        await phone.require(ROUTES["list_translation_languages"])
        return await phone.get(
            "/v1/translation/languages", {"target": target, "source": source}
        )
