"""Async HTTP transport to the phone, plus the live capability cache.

Mirrors the helper shapes already proven in `examples/python/fastapi_proxy.py`
rather than `examples/python/client.py`, which is synchronous and writes results
to disk. The phone's error envelope is translated into `ToolError` so the
message reaches the agent verbatim.
"""

from __future__ import annotations

import asyncio
import math
import time
from typing import Any, Awaitable, Callable

import httpx
from fastmcp.exceptions import ToolError
from loguru import logger

# The phone times out at 120 s and a heavy model can use most of that, so the
# client must wait longer than the server's own ceiling.
DEFAULT_TIMEOUT = 180.0

# Short, so a wrong address reports quickly instead of hanging the agent.
CONNECT_TIMEOUT = 5.0

# Availability is re-evaluated by the phone at most every 3 s (a capability can flip
# to true once a model finishes downloading), so the cache has to expire.
CAPABILITY_TTL = 30.0

# One resend after a `429 busy`: the phone's queue frees up within seconds, and
# an agent gains nothing from a raw "busy" it would retry anyway. The wait is
# the phone's `Retry-After` (5 s when absent), capped so a tool call never
# stalls long; a second busy goes back to the agent with the usual advice.
BUSY_RETRIES = 1
DEFAULT_RETRY_AFTER = 5.0
MAX_RETRY_AFTER = 10.0


class Connection:
    """Holds the shared `httpx.AsyncClient` and the cached capability list."""

    def __init__(
        self,
        base_url: str,
        token: str | None = None,
        timeout: float = DEFAULT_TIMEOUT,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep: Callable[[float], Awaitable[Any]] = asyncio.sleep,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.timeout = timeout
        # Injectable so tests can drive a fake phone without a real socket.
        self._transport = transport
        # Injectable so tests can skip the busy-retry wait.
        self._sleep = sleep
        self._client = self._build()
        self._capabilities: list[dict] | None = None
        self._fetched_at = 0.0

    def _build(self) -> httpx.AsyncClient:
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        return httpx.AsyncClient(
            base_url=self.base_url,
            headers=headers,
            # Connect fast so a wrong address fails in seconds rather than
            # hanging the agent for the full read timeout; read slowly because
            # a heavy model can take most of the phone's 120 s ceiling.
            timeout=httpx.Timeout(
                connect=CONNECT_TIMEOUT, read=self.timeout, write=30.0, pool=5.0
            ),
            # The phone runs 2 vision requests concurrently and 1 each for
            # chat/speech/sound/Shazam/image-gen. Fanning out further just
            # waits in the phone's queue, which answers 429 busy after 10 s.
            limits=httpx.Limits(max_connections=8, max_keepalive_connections=4),
            # An ambient HTTP_PROXY/HTTPS_PROXY must never intercept traffic to
            # a LAN address — that failure looks like an unreachable phone.
            trust_env=False,
            transport=self._transport,
        )

    async def reconnect(self, base_url: str, token: str | None) -> None:
        """Point at a different phone, dropping the old client and cache.

        The new address and token are checked first, on `/v1/capabilities`:
        `/health` answers without a token, so it would call a wrong token
        "connected". On failure the old phone stays configured and the
        error is raised.
        """
        old = (self.base_url, self.token, self._client)
        self.base_url = base_url.rstrip("/")
        self.token = token
        self._client = self._build()
        try:
            await self.get("/v1/capabilities")
        except BaseException:
            await self._client.aclose()
            self.base_url, self.token, self._client = old
            raise
        await old[2].aclose()
        self.invalidate()

    async def aclose(self) -> None:
        await self._client.aclose()

    def invalidate(self) -> None:
        self._capabilities = None
        self._fetched_at = 0.0

    # ---------------------------------------------------------------- core

    def _check(self, response: httpx.Response) -> Any:
        label = f"{response.request.method} {response.request.url.path}"
        if response.is_error:
            code, message = self._unwrap_error(response)
            logger.warning(f"{label} → {response.status_code} [{code}]: {message}")
            raise ToolError(self._explain(response.status_code, code, message))
        logger.info(f"{label} → {response.status_code}")
        try:
            return response.json()
        except ValueError as exc:
            # A proxy's HTML page or a cut body reached the model as a trace.
            raise ToolError(
                f"{label} answered {response.status_code} but not with JSON; "
                "is something other than the Sidecar ML app on that address?"
            ) from exc

    @staticmethod
    def _unwrap_error(response: httpx.Response) -> tuple[str, str]:
        try:
            error = response.json()["error"]
            return str(error["code"]), str(error["message"])
        except (KeyError, ValueError, TypeError):
            return f"http_{response.status_code}", response.text[:400] or response.reason_phrase

    @staticmethod
    def _explain(status: int, code: str, message: str) -> str:
        """Turn the phone's error into something an agent can act on."""
        if code == "capability_unavailable":
            return f"The phone cannot run this: {message}"
        if code == "busy":
            return (
                "The phone is busy with another request — retry in about 5 s "
                f"(Retry-After). Phone said: {message}"
            )
        if code == "too_many_connections":
            return (
                "The phone has too many open connections (other clients) — retry "
                f"in about 5 s (Retry-After). Phone said: {message}"
            )
        if code == "payload_too_large":
            return f"Input too large for the phone's 50 MB cap: {message}"
        if code == "image_too_large":
            return (
                "The image is larger than the phone accepts (50 MP for face "
                "transform, document correction and background removal; 100 MP "
                f"elsewhere) — scale it down. Phone said: {message}"
            )
        if code == "method_not_allowed":
            return f"The phone does not accept this HTTP method on this route: {message}"
        if code == "forbidden":
            return f"The phone's owner has switched this off on the phone: {message}"
        if code == "unauthorized":
            return (
                f"The phone rejected the bearer token: {message} "
                "Set SIDECAR_TOKEN or pass a token to sidecar_connect."
            )
        if code == "not_implemented":
            return f"Not available for this input: {message}"
        if code == "request_timeout":
            return f"The upload to the phone stalled (no data for 15 s); try again: {message}"
        if code == "timeout":
            return f"The phone stopped this request at its 120 s limit: {message}"
        return f"[{status} {code}] {message}"

    def _unreachable(self, exc: Exception) -> ToolError:
        return ToolError(
            f"Could not reach a Sidecar ML phone at {self.base_url} ({exc}). "
            "Check the iPhone is awake with the app in the foreground on the same "
            "network, then use sidecar_discover to find it or sidecar_connect to "
            "set the address."
        )

    async def _send(self, method: str, path: str, **kwargs: Any) -> Any:
        """Send and check, resending once after a `429 busy`. Every body here
        is bytes or JSON, so the resend carries the same request."""
        attempt = 0
        while True:
            try:
                response = await self._client.request(method, path, **kwargs)
            except (httpx.ReadTimeout, httpx.WriteTimeout) as exc:
                # Connected, but the upload or the answer took too long: the
                # phone is there, just slow.
                raise ToolError(
                    f"The phone at {self.base_url} did not answer in time ({exc}). "
                    "It may still be working on a large input; try a smaller one."
                ) from exc
            except httpx.HTTPError as exc:
                raise self._unreachable(exc) from exc
            if attempt < BUSY_RETRIES and _is_busy(response):
                delay = _retry_delay(response)
                logger.info(
                    f"{method} {response.request.url.path} → 429 busy, "
                    f"retrying in {delay:g}s"
                )
                await self._sleep(delay)
                attempt += 1
                continue
            return self._check(response)

    async def get(self, path: str, params: dict | None = None) -> Any:
        return await self._send("GET", path, params=_clean(params))

    async def post_json(self, path: str, body: dict, params: dict | None = None) -> Any:
        return await self._send(
            "POST", path, json=_clean(body), params=_clean(params)
        )

    async def post_raw(
        self,
        path: str,
        data: bytes,
        content_type: str,
        params: dict | None = None,
    ) -> Any:
        """Post binary as the raw request body — the phone takes no multipart."""
        return await self._send(
            "POST",
            path,
            content=data,
            params=_clean(params),
            headers={"Content-Type": content_type},
        )

    # -------------------------------------------------------- capabilities

    async def capabilities(self, force: bool = False) -> list[dict]:
        """Cached `GET /v1/capabilities`, refreshed after CAPABILITY_TTL."""
        fresh = time.monotonic() - self._fetched_at < CAPABILITY_TTL
        if self._capabilities is not None and fresh and not force:
            return self._capabilities
        result = await self.get("/v1/capabilities")
        if not isinstance(result, list):
            raise ToolError("Unexpected /v1/capabilities response — expected a JSON array.")
        self._capabilities = result
        self._fetched_at = time.monotonic()
        return result

    async def capability_for_route(self, route: str) -> dict | None:
        """Find the capability serving `"POST /v1/vision/ocr"`-style route."""
        for capability in await self.capabilities():
            if route in capability.get("endpoints", []):
                return capability
        return None

    async def require(self, route: str) -> None:
        """Raise with the phone's own reason if `route`'s capability is off.

        Belt-and-braces alongside tool gating: a host that caches the tool list
        would otherwise call a tool the phone can no longer serve.
        """
        try:
            capability = await self.capability_for_route(route)
        except ToolError:
            return  # Capability probe failed; let the real call report the error.
        if capability is not None and not capability.get("available", True):
            reason = capability.get("reason", "no reason given")
            raise ToolError(
                f"'{capability.get('name', route)}' is unavailable on this phone: {reason}"
            )


def _clean(mapping: dict | None) -> dict:
    """Drop None values — the API omits absent fields rather than sending null."""
    return {k: v for k, v in (mapping or {}).items() if v is not None}


def _is_busy(response: httpx.Response) -> bool:
    """True for the phone's own `429 busy` envelope (not a proxy's bare 429)."""
    if response.status_code != 429:
        return False
    try:
        return response.json()["error"]["code"] == "busy"
    except (KeyError, ValueError, TypeError):
        return False


def _retry_delay(response: httpx.Response) -> float:
    """`Retry-After` in seconds (5 s when absent or unusable), capped at 10 s."""
    try:
        value = float(response.headers.get("retry-after", ""))
    except ValueError:
        value = DEFAULT_RETRY_AFTER
    if not math.isfinite(value) or value < 0:
        value = DEFAULT_RETRY_AFTER
    return min(value, MAX_RETRY_AFTER)
