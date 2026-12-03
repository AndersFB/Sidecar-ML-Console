"""The phone-response recorder: its request plan, scrubbing, and dry run.

Everything here is offline — `httpx.MockTransport` stands in for the phone, and
the dry-run test makes any real client construction fail loudly.
"""

from __future__ import annotations

import base64
import importlib.util
import json
import sys
from pathlib import Path

import httpx
import pytest

from .test_route_coverage import ALL_ROUTES

_PATH = Path(__file__).resolve().parents[1] / "scripts" / "record_phone_responses.py"
_spec = importlib.util.spec_from_file_location("record_phone_responses", _PATH)
recorder = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = recorder  # dataclasses look their module up here
_spec.loader.exec_module(recorder)

TOKEN = "s3cret-token-value"


# --------------------------------------------------------------------- plan


def test_plan_names_only_real_routes():
    assert {step.route for step in recorder.PLAN} <= ALL_ROUTES


def test_plan_never_touches_streams_broadcasts_or_song_id():
    routes = {step.route for step in recorder.PLAN}
    assert not routes & set(recorder.NOT_RECORDED)
    for route in routes:
        assert not route.endswith(("/stream", "/broadcast")), route
    assert "POST /v1/shazam/match" not in routes


def test_every_route_is_either_planned_or_excluded_with_a_reason():
    planned = {step.route for step in recorder.PLAN}
    assert ALL_ROUTES - planned == set(recorder.NOT_RECORDED)


def test_sample_media_are_valid():
    assert recorder.sample_png().startswith(b"\x89PNG\r\n\x1a\n")
    wav = recorder.sample_wav()
    assert wav[:4] == b"RIFF" and wav[8:12] == b"WAVE"


# -------------------------------------------------------------------- scrub


def test_scrub_replaces_base64_payloads_with_a_marker():
    blob = base64.b64encode(b"x" * 300).decode()
    out = recorder.scrub({
        "data_base64": blob,
        "data": [{"b64_json": "QUJD"}],       # short, but the key says base64
        "other": blob,                         # long base64 under any key
        "text": "hello there",
    })
    assert out["data_base64"] == f"<base64 omitted: {len(blob)} chars>"
    assert out["data"][0]["b64_json"].startswith(recorder.BASE64_MARKER_PREFIX)
    assert out["other"].startswith(recorder.BASE64_MARKER_PREFIX)
    assert out["text"] == "hello there"


def test_scrub_keeps_an_existing_marker_unchanged():
    marker = "<base64 omitted: 96 chars>"
    assert recorder.scrub({"data_base64": marker}) == {"data_base64": marker}


def test_scrub_removes_addresses_host_names_and_device_names():
    out = recorder.scrub({
        "url": "http://192.168.1.20:8080/v1/models",
        "v6": "listening on [fe80::1c2b:3aff:fe4d:5e6f]:8080",
        "bonjour": "Kitchen-iPhone.local",
        "label": "Sam's iPhone",
        "device_name": "Sam's iPhone",
        "hostname": "phone",
        "nested": [{"ip": "10.0.0.2", "id": "chat"}],
    })
    text = json.dumps(out)
    for leak in ("192.168", "fe80", "Kitchen", "Sam", "10.0.0.2"):
        assert leak not in text, leak
    assert out["url"] == "http://<ip>/v1/models"
    # Identifying keys keep their name (so the docs test still sees them) but
    # lose their value.
    assert out["device_name"] == out["hostname"] == recorder.REDACTED
    assert out["nested"] == [{"ip": recorder.REDACTED, "id": "chat"}]


@pytest.mark.parametrize("text, name", [
    ("Robin Lee's iPhone", "Robin"),
    ("Robin' iPhone", "Robin"),
    ("Sam\u2019s iPad", "Sam"),
    ("Annes-iPhone", "Annes"),
    ("iPhone-Robin", "Robin"),
    ("Annes-iPhone-2", "Annes"),
    ("http://Annes-iPhone:8080/v1", "Annes"),
    ("Kim's MacBook Pro", "Kim"),
    ("Annes-iPhone.local", "Annes"),
])
def test_scrub_removes_every_device_name_form(text, name):
    out = recorder.scrub({"label": text})["label"]
    assert name not in out, out
    assert not recorder.find_leaks(out)


@pytest.mark.parametrize("text", [
    "kitchen.lan", "phone.local", "box.home", "nas.internal", "phone.fritz.box",
    "phone.home.arpa", "http://phone.local:8080/health",
])
def test_scrub_replaces_home_router_host_names(text):
    out = recorder.scrub({"where": text})["where"]
    assert "<host>" in out and "phone" not in out and "kitchen" not in out, out


@pytest.mark.parametrize("text", [
    "fe80::1%en0", "[fe80::1c2b:3aff:fe4d:5e6f%en0]:8080", "2001:db8::1", "::1",
])
def test_scrub_replaces_ipv6_with_its_zone_id(text):
    assert recorder.scrub({"where": text})["where"] == "<ip>"


def test_ipv4_only_for_real_octets_and_never_under_a_version_key():
    out = recorder.scrub({"version": "26.1.0.1", "app_version": "192.168.1.20",
                          "os_version": "26.1.0.1", "note": "192.168.1.20",
                          "big": "999.1.1.1", "long": "1.2.3.4.5"})
    assert out["version"] == out["os_version"] == "26.1.0.1"
    assert out["app_version"] == "192.168.1.20"  # a version key is never an address
    assert out["note"] == "<ip>"
    assert out["big"] == "999.1.1.1" and out["long"] == "1.2.3.4.5"


def test_scrub_replaces_the_url_host_literally():
    secrets = recorder.secrets_for("http://my-phone-name:8080", TOKEN)
    out = recorder.scrub({"note": "served by my-phone-name:8080 for MY-PHONE-NAME",
                          "echo": TOKEN}, secrets)
    text = json.dumps(out)
    assert "phone-name" not in text.lower() and TOKEN not in text
    assert recorder.find_leaks(out, secrets) == []


def test_find_leaks_reports_whatever_scrubbing_missed():
    leaks = recorder.find_leaks(
        {"a": "10.0.0.2", "b": ["fe80::1"], "c": {"x.local": "Annes-iPhone"},
         "version": "26.1.0.1", "d": "ok"}, ["secret-host"])
    kinds = sorted(leak.split(" ")[0] for leak in leaks)
    assert kinds == ["IPv4", "IPv6", "device", "host"]
    assert recorder.find_leaks({"e": "via SECRET-host"}, ["secret-host"])


def test_scrub_leaves_ordinary_values_alone():
    body = {"identifier": "com.apple.voice.compact.en-US.Samantha", "at": "12:30:45",
            "version": "1.0", "name": "Giant", "confidence": 0.9}
    assert recorder.scrub(body) == body


def test_scrub_redacts_the_token_wherever_it_appears():
    out = recorder.scrub({"echo": f"Bearer {TOKEN}", "token": TOKEN}, TOKEN)
    assert TOKEN not in json.dumps(out)


# ------------------------------------------------------------------- record


def _fake_phone_handler(seen: list[httpx.Request]):
    wav = base64.b64encode(recorder.sample_wav(0.1)).decode()

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        path = request.url.path
        if path == "/health":
            return httpx.Response(200, json={"status": "ok", "version": "2.3",
                                             "address": "192.168.1.20"})
        if path == "/v1/speech/speak":
            return httpx.Response(200, json={"content_type": "audio/wav", "data_base64": wav})
        if path == "/v1/vision/person-segmentation":
            return httpx.Response(200, content=b"\x89PNG", headers={"content-type": "image/png"})
        if path == "/v1/images/generations":
            return httpx.Response(503, json={"error": {"code": "capability_unavailable"}})
        # Echo the auth header back, as a misbehaving server might.
        return httpx.Response(200, json={"echo": request.headers.get("authorization", "")})

    return handler


def test_record_sends_the_token_but_never_stores_it():
    seen: list[httpx.Request] = []
    with httpx.Client(base_url="http://phone.test",
                      transport=httpx.MockTransport(_fake_phone_handler(seen))) as client:
        entries = recorder.record(client, TOKEN, log=lambda *_: None)

    assert len(seen) == len(recorder.PLAN)
    assert all(r.headers["authorization"] == f"Bearer {TOKEN}" for r in seen)
    assert all(r.headers["accept"] == "application/json" for r in seen)
    text = json.dumps(entries)
    assert TOKEN not in text
    assert "192.168" not in text
    assert entries["GET /health"]["body"] == {"status": "ok", "version": "2.3", "address": "<ip>"}
    assert entries["POST /v1/vision/person-segmentation"]["body"] == "<non-JSON body: 4 bytes>"
    assert recorder.app_version_of(entries) == "2.3"


def test_record_feeds_the_phones_own_speech_to_the_audio_routes():
    seen: list[httpx.Request] = []
    with httpx.Client(base_url="http://phone.test",
                      transport=httpx.MockTransport(_fake_phone_handler(seen))) as client:
        recorder.record(client, None, log=lambda *_: None)
    transcribe = next(r for r in seen if r.url.path == "/v1/speech/transcribe")
    assert transcribe.content == recorder.sample_wav(0.1)
    assert "authorization" not in transcribe.headers


def test_merge_refuses_unless_health_answered():
    unauthorized = {"status": 401, "body": {"error": {"code": "unauthorized"}}}
    with pytest.raises(recorder.RecordingRefused):
        recorder.merge({"responses": {}}, {"GET /health": unauthorized,
                                           "GET /": unauthorized}, None, log=lambda *_: None)


def test_merge_skips_a_failure_with_no_earlier_entry_and_keeps_the_app_version():
    ok = {"status": 200, "source": recorder.PHONE_SOURCE, "body": {"app": "Sidecar ML"}}
    failed = {"status": 500, "source": recorder.PHONE_SOURCE, "body": {"error": {}}}
    logged: list[str] = []
    merged = recorder.merge({"app_version": "1.4", "responses": {}},
                            {"GET /": ok, "GET /health": failed,
                             "POST /v1/vision/ocr": failed}, None, log=logged.append)
    assert set(merged["responses"]) == {"GET /"}
    assert merged["app_version"] == "1.4"
    assert any("skipped POST /v1/vision/ocr" in line for line in logged)


def test_merge_keeps_a_good_entry_over_a_failed_recording_and_unplanned_routes():
    good = {"status": 200, "content_type": "application/json", "source": "seed", "body": {"data": []}}
    existing = {"responses": {"POST /v1/images/generations": good,
                              "POST /v1/shazam/match": good}}
    failed = {"status": 503, "content_type": "application/json",
              "source": recorder.PHONE_SOURCE, "body": {"error": {}}}
    ok = {"status": 200, "content_type": "application/json",
          "source": recorder.PHONE_SOURCE, "body": {"status": "ok"}}
    merged = recorder.merge(existing, {"POST /v1/images/generations": failed,
                                       "GET /health": ok}, "2.3", log=lambda *_: None)
    assert merged["responses"]["POST /v1/images/generations"] is good
    assert merged["responses"]["POST /v1/shazam/match"] is good
    assert merged["responses"]["GET /health"] is ok
    assert merged["app_version"] == "2.3" and merged["recorded_at"]
    assert merged["source"].startswith("mixed")


def test_main_writes_a_token_free_fixtures_file(tmp_path, monkeypatch):
    seen: list[httpx.Request] = []
    real_client = httpx.Client

    def client(**kwargs):
        assert kwargs["trust_env"] is False  # an ambient proxy must not see LAN traffic
        return real_client(base_url=kwargs["base_url"],
                           transport=httpx.MockTransport(_fake_phone_handler(seen)))

    monkeypatch.setattr(httpx, "Client", client)
    monkeypatch.setenv("SIDECAR_TOKEN", TOKEN)
    out = tmp_path / "phone_responses.json"
    assert recorder.main(["--url", "http://phone.test", "--out", str(out)]) == 0

    text = out.read_text()
    assert TOKEN not in text
    fixtures = json.loads(text)
    assert fixtures["source"] == recorder.PHONE_SOURCE
    # The 503 (image generation) and the non-JSON body (person-segmentation)
    # had no earlier entry, so they are skipped rather than stored.
    assert set(fixtures["responses"]) == {step.route for step in recorder.PLAN} - {
        "POST /v1/images/generations", "POST /v1/vision/person-segmentation"}
    assert all(200 <= e["status"] < 300 for e in fixtures["responses"].values())


def _patch_client(monkeypatch, handler):
    real_client = httpx.Client
    monkeypatch.setattr(httpx, "Client", lambda **kw: real_client(
        base_url=kw["base_url"], transport=httpx.MockTransport(handler)))


def test_a_wrong_token_run_writes_nothing(tmp_path, monkeypatch, capsys):
    _patch_client(monkeypatch, lambda request: httpx.Response(
        401, json={"error": {"code": "unauthorized"}}))
    out = tmp_path / "phone_responses.json"
    out.write_text('{"responses": {}}')
    assert recorder.main(["--url", "http://phone.test", "--out", str(out), "--token", "bad"]) == 1
    assert out.read_text() == '{"responses": {}}'
    assert "Refusing to write" in capsys.readouterr().err


def test_main_refuses_when_something_private_survives_the_scrub(tmp_path, monkeypatch, capsys):
    seen: list[httpx.Request] = []
    _patch_client(monkeypatch, _fake_phone_handler(seen))
    monkeypatch.setattr(recorder, "scrub", lambda value, *a, **k: value)  # a scrub gap
    out = tmp_path / "phone_responses.json"
    assert recorder.main(["--url", "http://phone.test", "--out", str(out)]) == 1
    assert not out.exists()
    assert "IPv4 '192.168.1.20'" in capsys.readouterr().err


def test_main_refuses_when_an_old_entry_leaks(tmp_path, monkeypatch):
    seen: list[httpx.Request] = []
    _patch_client(monkeypatch, _fake_phone_handler(seen))
    out = tmp_path / "phone_responses.json"
    old = {"responses": {"POST /v1/shazam/match": {
        "status": 200, "source": "seed", "body": {"note": "Robin' iPhone"}}}}
    out.write_text(json.dumps(old))
    assert recorder.main(["--url", "http://phone.test", "--out", str(out)]) == 1
    assert json.loads(out.read_text()) == old


def test_dry_run_makes_no_network_call(tmp_path, monkeypatch, capsys):
    def no_network(*args, **kwargs):
        raise AssertionError("--dry-run must not create an HTTP client")

    monkeypatch.setattr(httpx, "Client", no_network)
    monkeypatch.setattr(httpx.Client, "send", no_network, raising=False)
    out = tmp_path / "phone_responses.json"
    assert recorder.main(["--dry-run", "--url", "http://phone.test", "--out", str(out)]) == 0

    printed = capsys.readouterr().out
    assert "GET /v1/capabilities" in printed
    assert "POST /v1/shazam/match" in printed  # listed under "Never recorded"
    assert not out.exists()


def test_a_real_run_requires_a_url(capsys):
    with pytest.raises(SystemExit):
        recorder.main([])
