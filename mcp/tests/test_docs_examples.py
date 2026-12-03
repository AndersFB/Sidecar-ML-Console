"""Doc drift tripwire: each docs/api/*.md response example against the phone.

`fixtures/phone_responses.json` holds what a real phone returned (recorded once
per release by `scripts/record_phone_responses.py`). Every key the phone sends
at the top level of a response must appear in that route's documented example,
so a field the app added or renamed cannot go undocumented.

Mapping: a docs page's `### \\`METHOD /path\\`` heading names the route, and the
first ```json block under that heading (before the next heading of the same or
a higher level) is its response example. Only routes present in both the
fixtures and the docs are compared. The examples elide long values with `…`;
those are normalised before parsing. A list body (the capabilities array) is
compared on the union of its items' keys. The check is one-way on purpose:
optional fields are omitted from responses, so an example may show keys this
one recording did not need to return.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from . import fake_phone

DOCS = Path(__file__).resolve().parents[2] / "docs" / "api"

# Recorded routes whose docs show no JSON response example. Listed explicitly so
# a newly undocumented route shows up as a failure, not a silent skip.
NO_DOC_EXAMPLE = {
    # The docs show only the raw `Accept: image/png` form; its JSON envelope is
    # the generic one described in docs/API.md → Receiving data.
    "POST /v1/vision/person-segmentation",
}

_HEADING = re.compile(r"^(#{1,6}) `([A-Z]+ /[^`]*)`", re.M)
_ANY_HEADING = re.compile(r"^(#{1,6}) ", re.M)
_JSON_BLOCK = re.compile(r"^```json\n(.*?)^```", re.M | re.S)


def parse_example(text: str):
    """Parse a docs JSON example whose long values are elided with `…`."""
    text = re.sub(r"\{\s*…\s*\}", "{}", text)       # { … }  → {}
    text = re.sub(r"\[\s*…\s*\]", "[]", text)       # [ … ]  → []
    text = re.sub(r",\s*…(?=\s*[\]}])", "", text)   # [a, …] → [a]
    text = text.replace('"…"', '""').replace("…", "null")
    return json.loads(text)


def doc_examples(docs: Path = DOCS) -> dict[str, tuple[str, object]]:
    """Route → (page name, parsed first JSON example under its heading)."""
    examples: dict[str, tuple[str, object]] = {}
    for page in sorted(docs.glob("*.md")):
        text = page.read_text()
        for match in _HEADING.finditer(text):
            level = len(match.group(1))
            start = match.end()
            end = len(text)
            for later in _ANY_HEADING.finditer(text, start):
                if len(later.group(1)) <= level:
                    end = later.start()
                    break
            block = _JSON_BLOCK.search(text, start, end)
            if block and match.group(2) not in examples:
                examples[match.group(2)] = (page.name, parse_example(block.group(1)))
    return examples


def top_level_keys(body) -> set[str]:
    if isinstance(body, dict):
        return set(body)
    if isinstance(body, list):
        return set().union(*(set(item) for item in body if isinstance(item, dict)))
    return set()


def missing_from_doc(doc_example, recorded_body) -> set[str]:
    """Keys the phone returns that the docs example does not show."""
    return top_level_keys(recorded_body) - top_level_keys(doc_example)


def _successful_recordings() -> dict[str, object]:
    return {route: entry["body"] for route, entry in fake_phone.RESPONSES.items()
            if 200 <= entry["status"] < 300}


EXAMPLES = doc_examples()
RECORDED = _successful_recordings()
SHARED = sorted(set(EXAMPLES) & set(RECORDED))


def test_the_mapping_finds_the_documented_routes():
    """Guard the parser itself: if it silently found nothing, every check passes."""
    assert len(SHARED) >= 30, SHARED


def test_every_recorded_route_has_a_doc_example_or_is_listed():
    assert set(RECORDED) - set(EXAMPLES) == NO_DOC_EXAMPLE


@pytest.mark.parametrize("route", SHARED)
def test_doc_example_shows_every_key_the_phone_returns(route: str):
    page, example = EXAMPLES[route]
    missing = missing_from_doc(example, RECORDED[route])
    assert not missing, f"docs/api/{page} example for {route} lacks {sorted(missing)}"


# ------------------------------------------------------------ the comparator


def test_comparator_flags_a_key_the_doc_lacks():
    assert missing_from_doc({"text": ""}, {"text": "x", "lines": []}) == {"lines"}


def test_comparator_allows_optional_keys_only_the_doc_shows():
    assert missing_from_doc({"languages": [], "pair_status": "installed"},
                            {"languages": ["en"]}) == set()


def test_comparator_uses_the_union_of_list_item_keys():
    doc = [{"id": "a", "available": True}]
    phone = [{"id": "a", "available": True}, {"id": "b", "available": False, "reason": "x"}]
    assert missing_from_doc(doc, phone) == {"reason"}


def test_a_doc_example_missing_a_recorded_key_fails_the_check():
    """End to end on the real seed: drop one key from a real doc example."""
    _, example = EXAMPLES["POST /v1/vision/ocr"]
    trimmed = {k: v for k, v in example.items() if k != "lines"}
    assert missing_from_doc(trimmed, RECORDED["POST /v1/vision/ocr"]) == {"lines"}


def test_parse_example_reads_elided_docs_json():
    text = '{ "a": [0.1, -0.2, …], "b": { … }, "c": [{ "x": 1 }, …], "d": "…" }'
    assert parse_example(text) == {"a": [0.1, -0.2], "b": {}, "c": [{"x": 1}], "d": ""}


def test_doc_examples_stop_at_the_next_heading(tmp_path):
    (tmp_path / "x.md").write_text(
        "### `GET /a`\n\nno example\n\n### `GET /b`\n\n```json\n{ \"k\": 1 }\n```\n"
    )
    assert doc_examples(tmp_path) == {"GET /b": ("x.md", {"k": 1})}
