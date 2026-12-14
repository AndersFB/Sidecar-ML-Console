# Python examples

Talk to the Sidecar ML iPhone server from Python. CLIs are built with
[typer](https://typer.tiangolo.com), logging with [loguru](https://github.com/Delgan/loguru).
Requires **Python 3.10+**.

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
```

| File | What it shows |
|---|---|
| `client.py` | A typed `SidecarClient` wrapping every endpoint, with loguru request logging |
| `demo.py` | Typer CLI with a command for every endpoint — `python demo.py --help` |
| `fastapi_proxy.py` | FastAPI mirror of the **full** phone API with a Swagger UI (`/docs`) |
| `discover.py` | Find phones on the LAN via Bonjour (`_sidecarml._tcp`) |

```bash
# CLI — address via flag or SIDECAR_URL env; -q hides request logs
python demo.py --base-url http://<phone-ip>:8080 capabilities
python demo.py ocr photo.jpg
python demo.py translate "Good morning" --target de

# FastAPI proxy — every phone endpoint, interactive docs at /docs
SIDECAR_URL=http://<phone-ip>:8080 uvicorn fastapi_proxy:app --reload
open http://127.0.0.1:8000/docs
```

The proxy passes the phone's errors through unchanged (status, body and the
`Retry-After` / `WWW-Authenticate` / `Allow` headers). When the phone can't be
reached it answers `502 upstream_unreachable`, and when a non-streaming
request takes longer than the proxy's 180 s it answers `504 upstream_timeout`, in the same error format.
A request body FastAPI itself rejects (a missing field, a wrong type, an
unknown chat role) answers `400 bad_request` in the phone's format too, not
FastAPI's `422`. Connecting to the phone gives up after 10 s.

The proxy has no authentication of its own: it sends `SIDECAR_TOKEN` to the
phone for everyone who can reach it. Keep it on `127.0.0.1` (uvicorn's
default) unless you put your own auth in front of it.

The chat endpoint is OpenAI-compatible, so the official SDK also works directly
(`pip install openai` — it's not in `requirements.txt`):

```python
from openai import OpenAI

phone = OpenAI(base_url="http://<phone-ip>:8080/v1", api_key="unused")
reply = phone.chat.completions.create(
    model="apple-fm",
    messages=[{"role": "user", "content": "Hello from the OpenAI SDK!"}],
)
print(reply.choices[0].message.content)
```

If you enabled auth in the app's Settings, pass the token:
`SidecarClient(url, token="…")`, `--token`/`SIDECAR_TOKEN` for the CLIs,
or `api_key="<token>"` with the OpenAI SDK.

When the phone is busy with another request it answers `429 busy`. Pass
`SidecarClient(url, retries=2)` to have the client wait the phone's
`Retry-After` (5 s if missing, at most 30 s) and resend, up to that many times.
The default `retries=0` raises the error straight away. Other errors are never
retried, and a streamed chat or broadcast is retried only before any of it
has arrived.

Offline tests for the client and the proxy (no phone needed, no extra packages):
`python -m unittest test_client test_proxy`.

`client.py` logs every request through loguru; silence it from your own code
with `from loguru import logger; logger.disable("client")`.

Looking to give an **AI agent** access to the phone? See [`mcp/`](../../mcp/) —
an MCP server exposing every route as a tool. It is a separate project root with
its own `pyproject.toml` and venv, so `requirements.txt` here does not cover it.
