#!/usr/bin/env python3
"""Record a real Sidecar ML phone's responses into the test fixtures file.

Run by hand once per release, against your own phone on your own network:

    cd mcp
    .venv/bin/python scripts/record_phone_responses.py --url http://PHONE:8080
    .venv/bin/python scripts/record_phone_responses.py --dry-run   # plan only, no network

The fixtures file (`tests/fixtures/phone_responses.json`) feeds
`tests/fake_phone.py` and `tests/test_docs_examples.py`, so the offline fake and
the docs are checked against what the phone really returns. Tests and CI never
run this script.

Every request is read-only or side-effect free: lists, presets, health, and
one-shot POSTs with tiny built-in inputs (a generated gradient PNG, a short
tone or the phone's own TTS clip, one short sentence). Nothing starts a
broadcast, a WebSocket stream, the camera or the microphone, and Song ID is
left out because it sends audio to Apple.

Responses are scrubbed before they are written (see mcp/README.md for the rules,
and the run writes nothing when a leak survives): base64 payloads are replaced by
a marker, IP addresses, `.local` host names and device names are removed, and
the bearer token is never written anywhere.
"""

from __future__ import annotations

import argparse
import base64
import datetime as _dt
import io
import json
import math
import os
import re
import struct
import sys
import wave
import zlib
from urllib.parse import urlsplit
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

DEFAULT_OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "phone_responses.json"

SCHEMA = 1
SEED_SOURCE = "seed from fake_phone — replace by running the recorder against a phone"
PHONE_SOURCE = "recorded from a phone by scripts/record_phone_responses.py"

# The marker that stands in for a base64 payload. fake_phone.py swaps it back
# for real bytes, so keep the prefix stable.
BASE64_MARKER = "<base64 omitted: {n} chars>"
BASE64_MARKER_PREFIX = "<base64 omitted"

SAMPLE_TEXT = "Hello from Sidecar ML."


# ------------------------------------------------------------------ samples

def sample_png(size: int = 64) -> bytes:
    """A small grey gradient PNG, built with the stdlib only."""
    rows = b"".join(
        b"\x00" + bytes((x * 4 + y * 2) % 256 for x in range(size) for _ in range(3))
        for y in range(size)
    )

    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    header = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def sample_wav(seconds: float = 1.0, rate: int = 16000) -> bytes:
    """A short 440 Hz tone as 16-bit mono WAV."""
    frames = b"".join(
        struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / rate)))
        for i in range(int(seconds * rate))
    )
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(frames)
    return buffer.getvalue()


# --------------------------------------------------------------------- plan

@dataclass
class Step:
    """One request. `body` is `png`/`wav` (raw bytes), a dict (JSON), or None."""

    method: str
    path: str
    query: dict[str, str] = field(default_factory=dict)
    body: Any = None

    @property
    def route(self) -> str:
        return f"{self.method} {self.path}"

    def describe(self) -> dict:
        """What was sent, for the fixtures file — never the payload bytes."""
        sent: dict[str, Any] = {}
        if self.query:
            sent["query"] = dict(self.query)
        if isinstance(self.body, str):
            sent["body"] = f"<sample {self.body}>"
        elif isinstance(self.body, dict):
            sent["body"] = _describe_json(self.body)
        return sent


def _describe_json(body: dict) -> dict:
    out = {}
    for key, value in body.items():
        if isinstance(value, str) and value in ("png", "wav") and key.endswith("_base64"):
            out[key] = f"<sample {value}>"
        else:
            out[key] = value
    return out


# Ordered: speak runs before the audio routes so they can use the phone's own
# speech instead of a bare tone (transcribe/respeak need words to work on).
PLAN: list[Step] = [
    Step("GET", "/"),
    Step("GET", "/health"),
    Step("GET", "/v1/capabilities"),
    Step("GET", "/v1/models"),
    Step("GET", "/v1/images/styles"),
    Step("GET", "/v1/speech/voices"),
    Step("GET", "/v1/speech/transcribe/locales"),
    Step("GET", "/v1/voice/presets"),
    Step("GET", "/v1/face/presets"),
    Step("GET", "/v1/translation/languages", {"source": "en", "target": "de"}),
    Step("GET", "/v1/sound/labels"),
    Step("POST", "/v1/chat/completions", body={
        "messages": [{"role": "user", "content": "Say hello in three words."}],
        "max_tokens": 16}),
    Step("POST", "/v1/vision/ocr", body="png"),
    Step("POST", "/v1/vision/barcodes", body="png"),
    Step("POST", "/v1/vision/classify", body="png"),
    Step("POST", "/v1/vision/feature-print", body="png"),
    Step("POST", "/v1/vision/similarity", body={"image_a_base64": "png", "image_b_base64": "png"}),
    Step("POST", "/v1/vision/subject-mask", body="png"),
    Step("POST", "/v1/vision/person-segmentation", body="png"),
    Step("POST", "/v1/vision/faces", body="png"),
    Step("POST", "/v1/vision/body-pose", body="png"),
    Step("POST", "/v1/vision/hand-pose", body="png"),
    Step("POST", "/v1/vision/document", body="png"),
    Step("POST", "/v1/face/transform", body="png"),
    Step("POST", "/v1/images/generations", body={"prompt": "a red apple", "n": 1}),
    Step("POST", "/v1/speech/speak", body={"text": SAMPLE_TEXT}),
    Step("POST", "/v1/speech/transcribe", {"locale": "en-US"}, body="wav"),
    Step("POST", "/v1/voice/transform", {"preset": "giant"}, body="wav"),
    Step("POST", "/v1/voice/analyze", body="wav"),
    Step("POST", "/v1/voice/respeak", body={"audio_base64": "wav"}),
    Step("POST", "/v1/sound/classify", body="wav"),
    Step("POST", "/v1/translation/translate", body={"text": SAMPLE_TEXT, "source": "en", "target": "de"}),
    Step("POST", "/v1/nlp/analyze", body={"text": SAMPLE_TEXT}),
    Step("POST", "/v1/nlp/embed", body={"texts": [SAMPLE_TEXT, "Good morning."]}),
    Step("POST", "/v1/nlp/similarity", body={"text_a": SAMPLE_TEXT, "text_b": "Hi from Sidecar ML."}),
]

# Never recorded: long-lived streams that would hold the phone's one session
# per modality (and the broadcasts use its camera and mic), and Song ID, which
# sends an audio fingerprint to Apple. Their fixture entries, if any, are kept.
NOT_RECORDED = {
    "GET /v1/voice/stream": "WebSocket stream (mic session)",
    "GET /v1/voice/broadcast": "broadcasts the phone's microphone",
    "GET /v1/face/stream": "WebSocket stream (camera session)",
    "GET /v1/face/broadcast": "broadcasts the phone's camera",
    "POST /v1/shazam/match": "leaves the phone: audio fingerprint goes to Apple",
    "POST /v1/images/stylize": "needs a photo of a person",
}


# -------------------------------------------------------------------- scrub

_OCTET = r"(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)"
# A dotted quad of real octets; "999.1.1.1" or "1.2.3.4.5" is not an address.
_IPV4 = re.compile(rf"(?<![\d.]){_OCTET}(?:\.{_OCTET}){{3}}(?::\d+)?(?![\d.])")
# Includes a zone id (fe80::1%en0) and the [addr]:port form.
_IPV6 = re.compile(
    r"(?<![\w:.])\[?(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?:%[\w.-]+)?\]?(?::\d+)?(?![\w:%])"
)
_HOME_DOMAINS = r"(?:local|lan|home|internal|fritz\.box|home\.arpa)"
_LOCAL_HOST = re.compile(rf"\b[\w-]+(?:\.[\w-]+)*?\.{_HOME_DOMAINS}\b\.?(?::\d+)?", re.I)
_DEVICE = r"(?:iPhone|iPad|iMac|MacBook(?:[\s-](?:Pro|Air))?|Mac)"
_DEVICE_NAME = re.compile(
    # "Robin Lee's iPhone", "Robin' iPhone", "Sam’s iPad" (up to three words before)
    rf"(?:[\w-]+\s+){{0,3}}[\w-]+(?:['’]s|s['’]|['’])\s+{_DEVICE}\b"
    # "Annes-iPhone", "iPhone-Robin", "Annes-iPhone-2" (hostname style)
    rf"|\b(?:[\w]+-)+{_DEVICE}(?:-[\w-]+)?\b|\b{_DEVICE}(?:-[\w]+)+\b",
    re.I,
)
_BASE64 = re.compile(r"^[A-Za-z0-9+/_-]+={0,2}$")
_VERSION_KEY = re.compile(r"version", re.I)

# Keys whose values identify the device or network. The key stays, so the docs
# test still sees it; only the value is replaced.
REDACT_KEYS = {
    "device_name", "devicename", "hostname", "ip", "ip_address", "local_url",
    "url_lan", "bonjour_name", "serial", "serial_number", "udid",
    "identifier_for_vendor", "token", "model_identifier",
}
REDACTED = "<redacted>"
# Keys that always carry base64, however short.
BASE64_KEYS = ("_base64", "b64_json")


def _is_base64(key: str | None, value: str) -> bool:
    if key and (key.endswith(BASE64_KEYS[0]) or key == BASE64_KEYS[1]):
        return True
    return len(value) >= 64 and " " not in value and bool(_BASE64.match(value))


def _looks_like_ipv6(text: str) -> bool:
    """An IPv6 address has "::" or a hex letter; "12:30:45" is a time, not an IP."""
    return "::" in text or bool(re.search(r"[a-fA-F]", text.split("%")[0]))


def _ipv6_or_keep(match: re.Match) -> str:
    return "<ip>" if _looks_like_ipv6(match.group(0)) else match.group(0)


def _secrets(secrets) -> list[str]:
    if not secrets:
        return []
    items = [secrets] if isinstance(secrets, str) else list(secrets)
    return sorted({s for s in items if s}, key=len, reverse=True)


def secrets_for(url: str | None, token: str | None) -> list[str]:
    """Literal strings that must never reach the file: the token, and the
    phone's address exactly as given on the command line."""
    found = [token] if token else []
    if url:
        parts = urlsplit(url)
        found += [url, url.rstrip("/"), parts.netloc, parts.hostname or ""]
    return _secrets(found)


def scrub_text(value: str, secrets=None, key: str | None = None) -> str:
    for secret in _secrets(secrets):
        value = re.sub(rf"(?<![\w-]){re.escape(secret)}(?![\w-])",
                       "<host>" if "." in secret or ":" in secret else REDACTED,
                       value, flags=re.I)
    value = _LOCAL_HOST.sub("<host>", value)
    value = _DEVICE_NAME.sub("<device>", value)
    value = _IPV6.sub(_ipv6_or_keep, value)
    if not (key and _VERSION_KEY.search(key)):  # "26.1.0.1" under version is a version
        value = _IPV4.sub("<ip>", value)
    return value


def scrub(value: Any, secrets=None, key: str | None = None) -> Any:
    """Return a copy of a JSON value that is safe to commit to a public repo.

    `secrets` is the token and/or the phone's address (a string or a list),
    replaced literally wherever they appear."""
    if isinstance(value, dict):
        return {scrub_text(k, secrets): REDACTED if k.lower() in REDACT_KEYS
                else scrub(v, secrets, k) for k, v in value.items()}
    if isinstance(value, list):
        return [scrub(item, secrets, key) for item in value]
    if isinstance(value, str):
        if value.startswith(BASE64_MARKER_PREFIX):
            return value
        if _is_base64(key, value):
            return BASE64_MARKER.format(n=len(value))
        return scrub_text(value, secrets, key)
    return value


def find_leaks(value: Any, secrets=None, key: str | None = None) -> list[str]:
    """What still looks private after scrubbing: every key and string is checked
    for the given secrets and for address, host and device-name patterns."""
    leaks: list[str] = []
    if isinstance(value, dict):
        for k, v in value.items():
            leaks += find_leaks(k, secrets)
            leaks += find_leaks(v, secrets, k)
    elif isinstance(value, list):
        for item in value:
            leaks += find_leaks(item, secrets, key)
    elif isinstance(value, str):
        lowered = value.lower()
        leaks += [f"secret in {value!r}" for s in _secrets(secrets) if s.lower() in lowered]
        leaks += [f"host {m.group(0)!r}" for m in _LOCAL_HOST.finditer(value)]
        leaks += [f"device name {m.group(0)!r}" for m in _DEVICE_NAME.finditer(value)]
        leaks += [f"IPv6 {m.group(0)!r}" for m in _IPV6.finditer(value)
                  if _looks_like_ipv6(m.group(0))]
        if not (key and _VERSION_KEY.search(key)):
            leaks += [f"IPv4 {m.group(0)!r}" for m in _IPV4.finditer(value)]
    return leaks


# ------------------------------------------------------------------- record

def _request_kwargs(step: Step, png: bytes, wav: bytes) -> dict:
    media = {"png": png, "wav": wav}
    types = {"png": "image/png", "wav": "audio/wav"}
    kwargs: dict[str, Any] = {"params": step.query or None,
                              "headers": {"Accept": "application/json"}}
    if isinstance(step.body, str) and step.body in media:
        kwargs["content"] = media[step.body]
        kwargs["headers"]["Content-Type"] = types[step.body]
    elif isinstance(step.body, dict):
        kwargs["json"] = {
            k: base64.b64encode(media[v]).decode()
            if isinstance(v, str) and v in media and k.endswith("_base64") else v
            for k, v in step.body.items()
        }
    return kwargs


def record(client, token: str | None = None, plan: list[Step] = PLAN, log=print,
           secrets=None) -> dict:
    """Run the plan with an httpx.Client and return scrubbed fixture entries.
    `secrets` (e.g. from secrets_for) are replaced literally; the token always is."""
    secrets = _secrets([token, *_secrets(secrets)])
    png, wav = sample_png(), sample_wav()
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    entries: dict[str, dict] = {}
    for step in plan:
        kwargs = _request_kwargs(step, png, wav)
        kwargs["headers"].update(headers)
        try:
            response = client.request(step.method, step.path, **kwargs)
        except Exception as exc:  # one failed route must not lose the rest
            log(f"  {step.route}: request failed ({type(exc).__name__})")
            continue
        content_type = response.headers.get("content-type", "")
        try:
            body = response.json()
        except ValueError:
            body = f"<non-JSON body: {len(response.content)} bytes>"
        if step.route == "POST /v1/speech/speak" and response.status_code == 200:
            # Feed the phone's own speech to the audio routes that need words.
            try:
                wav = base64.b64decode(body["data_base64"])
            except (KeyError, TypeError, ValueError):
                pass
        entries[step.route] = {
            "status": response.status_code,
            "content_type": content_type.split(";")[0].strip(),
            "request": step.describe(),
            "source": PHONE_SOURCE,
            "body": scrub(body, secrets),
        }
        log(f"  {step.route}: {response.status_code}")
    return entries


class RecordingRefused(Exception):
    """The run is not trustworthy enough to overwrite the fixtures file."""


def _ok(entry: dict | None) -> bool:
    return bool(entry) and 200 <= entry.get("status", 0) < 300 and isinstance(entry.get("body"), (dict, list))


def merge(existing: dict | None, recorded: dict, app_version: str | None, log=print) -> dict:
    """New fixtures from this run's entries.

    - Refuses (RecordingRefused) unless `GET /health` or `GET /` answered 2xx in
      this run, so a wrong token or address cannot replace everything with 401s.
    - A 2xx JSON entry replaces the old one. A failed or non-JSON one never
      does: the earlier entry is kept, and with none it is skipped, so every
      stored entry is a successful answer.
    - Routes not in the plan are kept; `app_version` falls back to the old one.
    """
    if not (_ok(recorded.get("GET /health")) or _ok(recorded.get("GET /"))):
        raise RecordingRefused(
            "neither GET /health nor GET / answered 2xx with JSON: check --url and the token")
    responses = dict((existing or {}).get("responses", {}))
    for route, entry in recorded.items():
        if _ok(entry):
            responses[route] = entry
        elif route in responses:
            log(f"  keeping the previous {route} entry: the phone answered {entry['status']}")
        else:
            log(f"  skipped {route}: the phone answered {entry['status']} and there is no earlier entry")
    sources = {entry.get("source") for entry in responses.values()}
    return {
        "schema": SCHEMA,
        "source": PHONE_SOURCE if sources == {PHONE_SOURCE} else
        "mixed — see each entry's source" if PHONE_SOURCE in sources else SEED_SOURCE,
        "recorded_at": _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat(),
        "app_version": app_version or (existing or {}).get("app_version"),
        "responses": dict(sorted(responses.items(), key=lambda kv: kv[0].split(" ", 1)[1])),
    }


def app_version_of(entries: dict) -> str | None:
    for route in ("GET /health", "GET /"):
        body = entries.get(route, {}).get("body")
        if isinstance(body, dict) and isinstance(body.get("version"), str):
            return body["version"]
    return None


def print_plan(url: str | None, out: Path, log=print) -> None:
    log(f"Would record {len(PLAN)} requests from {url or '<--url>'} into {out}:")
    for step in PLAN:
        sent = step.describe()
        extra = f"  {json.dumps(sent)}" if sent else ""
        log(f"  {step.route}{extra}")
    log("Never recorded:")
    for route, why in NOT_RECORDED.items():
        log(f"  {route}  ({why})")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--url", help="The phone, e.g. http://PHONE:8080")
    parser.add_argument("--token", default=os.environ.get("SIDECAR_TOKEN"),
                        help="Bearer token if enabled in the app (or env SIDECAR_TOKEN); never written")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--timeout", type=float, default=150.0)
    parser.add_argument("--dry-run", action="store_true", help="Print the plan; make no request")
    args = parser.parse_args(argv)

    if args.dry_run:
        print_plan(args.url, args.out)
        return 0
    if not args.url:
        parser.error("--url is required (or use --dry-run)")

    import httpx  # only needed for a real run

    secrets = secrets_for(args.url, args.token)

    print(f"Recording {len(PLAN)} requests into {args.out}")
    with httpx.Client(base_url=args.url.rstrip("/"), timeout=args.timeout,
                      trust_env=False) as client:
        entries = record(client, args.token, secrets=secrets)
    existing = json.loads(args.out.read_text()) if args.out.exists() else None
    try:
        fixtures = merge(existing, entries, app_version_of(entries))
    except RecordingRefused as exc:
        print(f"Refusing to write: {exc}. The fixtures file is unchanged.", file=sys.stderr)
        return 1
    text = json.dumps(fixtures, indent=2, ensure_ascii=False) + "\n"
    # When unsure, write nothing: check the whole output, old entries included.
    leaks = find_leaks(fixtures, secrets)
    leaks += [f"secret in output text" for s_ in secrets if s_.lower() in text.lower()]
    if leaks:
        print("Refusing to write: the output still looks private. The fixtures file is "
              "unchanged. Found:", file=sys.stderr)
        for leak in sorted(set(leaks))[:20]:
            print(f"  {leak}", file=sys.stderr)
        return 1
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(text)
    print(f"Wrote {len(fixtures['responses'])} routes. Now run the tests and review the diff.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
