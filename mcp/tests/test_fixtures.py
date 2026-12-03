"""The fake phone answers with the recorded fixture bodies."""

from __future__ import annotations

import base64
import json

import httpx
import pytest

from . import fake_phone
from .test_recorder import recorder

UNPINNED_GETS = [
    "GET /", "GET /health", "GET /v1/models", "GET /v1/speech/voices",
    "GET /v1/speech/transcribe/locales", "GET /v1/voice/presets", "GET /v1/face/presets",
    "GET /v1/sound/labels",
]


@pytest.fixture
async def http(phone_state):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=fake_phone.app),
                                 base_url="http://phone.test") as client:
        yield client


def test_fixtures_file_carries_its_metadata():
    assert {"schema", "source", "recorded_at", "app_version", "responses"} <= set(fake_phone.FIXTURES)


def test_fixtures_file_holds_no_address_host_or_device_name():
    """The recorder's own leak check, over every key and string in the file."""
    assert recorder.find_leaks(fake_phone.FIXTURES) == []
    text = fake_phone.FIXTURES_PATH.read_text()
    for pattern in (recorder._IPV4, recorder._LOCAL_HOST, recorder._DEVICE_NAME):
        assert not pattern.search(text), pattern.pattern
    assert not [m for m in recorder._IPV6.finditer(text) if recorder._looks_like_ipv6(m.group(0))]
    assert "Bearer " not in text and "Authorization" not in text


def test_every_stored_entry_is_a_successful_json_answer():
    """The recorder never stores a failure, so the fake need not replay status codes."""
    for route, entry in fake_phone.RESPONSES.items():
        assert 200 <= entry["status"] < 300, route
        assert isinstance(entry["body"], (dict, list)), route


@pytest.mark.parametrize("route", UNPINNED_GETS)
async def test_fake_serves_the_recorded_body_verbatim(http, route):
    method, path = route.split(" ", 1)
    response = await http.request(method, path)
    assert response.status_code == 200
    assert response.json() == fake_phone.RESPONSES[route]["body"]


async def test_a_changed_recording_changes_what_the_fake_serves(http, monkeypatch):
    entry = dict(fake_phone.RESPONSES["GET /v1/speech/voices"], body={"voices": [], "new_key": 1})
    monkeypatch.setitem(fake_phone.RESPONSES, "GET /v1/speech/voices", entry)
    assert (await http.get("/v1/speech/voices")).json() == {"voices": [], "new_key": 1}


@pytest.mark.parametrize("route", sorted(
    r for r, e in fake_phone.RESPONSES.items()
    if r.startswith("POST") and 200 <= e["status"] < 300 and isinstance(e["body"], dict)))
def test_fake_never_drops_a_key_the_phone_sends(phone_state, route):
    """Pinned fields may be added on top, but every recorded key comes through."""
    assert set(fake_phone.RESPONSES[route]["body"]) <= set(fake_phone.canned(route))


async def test_base64_markers_become_real_media(http):
    body = (await http.post("/v1/vision/subject-mask", content=fake_phone.PNG,
                            headers={"content-type": "image/png"})).json()
    assert base64.b64decode(body["data_base64"]) == fake_phone.PNG
    speech = (await http.post("/v1/speech/speak", json={"text": "hi"})).json()
    assert base64.b64decode(speech["data_base64"]) == fake_phone.WAV
    assert fake_phone.BASE64_MARKER_PREFIX not in json.dumps(fake_phone.canned("POST /v1/voice/respeak"))


async def test_pair_status_only_with_a_target(http):
    assert "pair_status" not in (await http.get("/v1/translation/languages")).json()
    with_target = (await http.get("/v1/translation/languages", params={"target": "de"})).json()
    assert with_target == fake_phone.RESPONSES["GET /v1/translation/languages"]["body"]
