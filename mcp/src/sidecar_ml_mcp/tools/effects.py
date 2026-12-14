"""Voice and face effects — the `/v1/voice/*` and `/v1/face/*` routes.

Only the one-shot routes get tools. The four streaming routes
(`GET /v1/{voice,face}/{stream,broadcast}`) are deliberately absent: a
WebSocket or a minutes-long MJPEG body has no meaning inside a
request/response tool call, and the phone admits exactly one session per
modality — an agent holding one would lock out the user's own console.
`tests/test_route_coverage.py` records that exclusion explicitly.
"""

from __future__ import annotations

import base64
import tempfile
import uuid
from pathlib import Path

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.utilities.types import Image

from ..media import check_base64_body, decode_envelope, image_format, resolve_media, save_bytes
from ..state import get_connection

ROUTES = {
    "list_voice_presets": "GET /v1/voice/presets",
    "transform_voice": "POST /v1/voice/transform",
    "analyze_voice": "POST /v1/voice/analyze",
    "respeak_audio": "POST /v1/voice/respeak",
    "list_face_presets": "GET /v1/face/presets",
    "transform_face": "POST /v1/face/transform",
}


# The documented parameter objects (docs/api/effects.md). Checked here so a
# misspelt key fails loudly instead of being silently ignored by the phone.
VOICE_PARAMETERS = {
    "pitch_cents", "rate", "brightness", "throat", "distortion",
    "distortion_preset", "reverb", "reverb_preset", "gain_db",
}
FACE_PARAMETERS = {
    "eye_size", "nose_width", "mouth_size", "chin_length", "face_width", "swirl",
    "smoothing", "warmth", "brightness", "saturation", "style", "style_amount",
    "mask_to_face", "mask_feather", "mask_expand",
}


def _check_parameters(parameters: dict | None, valid: set[str]) -> None:
    if parameters is None:
        return
    unknown = set(parameters) - valid
    if unknown:
        raise ToolError(
            f"Unknown parameters {sorted(unknown)}. Valid: {sorted(valid)}."
        )


async def _post_effect(
    phone, path: str, media: str, kind: str, parameters: dict | None, query: dict
) -> dict:
    """Raw upload, or the JSON body when a `parameters` object rides along —
    only the JSON path can carry one. The query fields go either way, and the
    phone applies them on top of the preset and parameters."""
    data, content_type = await resolve_media(media, kind)
    if parameters is None:
        return await phone.post_raw(path, data, content_type, query)
    check_base64_body(len(data))
    return await phone.post_json(
        path,
        {f"{kind}_base64": base64.b64encode(data).decode(), "parameters": parameters},
        query,
    )


def _voice_params(
    preset: str | None,
    pitch_cents: float | None,
    rate: float | None,
    brightness: float | None,
    throat: float | None,
    distortion: float | None,
    reverb: float | None,
    gain_db: float | None,
) -> dict:
    return {
        "preset": preset,
        "pitch_cents": pitch_cents,
        "rate": rate,
        "brightness": brightness,
        "throat": throat,
        "distortion": distortion,
        "reverb": reverb,
        "gain_db": gain_db,
    }


def _save_audio(envelope: dict, save_path: str | None, extra: dict) -> dict:
    """WAV to disk plus a compact summary.

    Audio is never inlined: the same reasoning as `speak_text` — a clip is
    megabytes of base64 that would swamp an agent's context for no benefit.
    """
    data, content_type = decode_envelope(envelope)
    target = save_path or str(
        Path(tempfile.gettempdir()) / f"sidecar-voice-{uuid.uuid4().hex[:8]}.wav"
    )
    summary = {
        "saved_to": save_bytes(data, target),
        "bytes": len(data),
        "content_type": content_type,
        "duration_s": envelope.get("duration_s"),
        "sample_rate": envelope.get("sample_rate"),
    }
    summary.update({k: v for k, v in extra.items() if v is not None})
    return summary


async def _b64(media: str, kind: str) -> str:
    data, _ = await resolve_media(media, kind)
    check_base64_body(len(data))
    return base64.b64encode(data).decode()


def register(mcp: FastMCP) -> None:
    # ---------------------------------------------------------------- voice

    @mcp.tool(tags={"voice-fx"}, annotations={"readOnlyHint": True})
    async def list_voice_presets() -> dict:
        """List the voice-changer presets and the effect-preset names it accepts.

        Returns the preset table plus the valid `distortion_preset` and
        `reverb_preset` names. Those two have no individual argument: pass
        them inside transform_voice's (or respeak_audio's) `parameters`
        object, e.g. {"reverb_preset": "cathedral"}.
        """
        phone = get_connection()
        await phone.require(ROUTES["list_voice_presets"])
        return await phone.get("/v1/voice/presets")

    @mcp.tool(tags={"voice-fx"}, output_schema=None)
    async def transform_voice(
        audio: str,
        preset: str | None = None,
        pitch_cents: float | None = None,
        rate: float | None = None,
        brightness: float | None = None,
        throat: float | None = None,
        distortion: float | None = None,
        reverb: float | None = None,
        gain_db: float | None = None,
        parameters: dict | None = None,
        save_path: str | None = None,
    ) -> dict:
        """Change a voice in an audio clip — pitch, timbre and character effects.

        The result is written to disk and the path returned, not inlined.

        Settings layer: `preset` is applied first, then `parameters` replaces
        it wholesale, then any individual value below overrides both. Every
        number is clamped by the phone, so an out-of-range value is corrected
        rather than rejected.

        Args:
            audio: A local file path, an http(s) URL, or base64-encoded audio.
            preset: A preset id from list_voice_presets, e.g. "giant", "robot".
            pitch_cents: Pitch shift, -2400 to 2400 (±1200 is an octave).
            rate: Speed multiplier, 0.5-2. Also changes the output duration.
            brightness: Spectral tilt, -1 to 1 — negative is chesty, positive nasal.
            throat: Mid-band emphasis, -1 to 1 — thickens or hollows out.
            distortion: Distortion blend, 0-1.
            reverb: Reverb blend, 0-1.
            gain_db: Output trim, -12 to 12.
            parameters: A full voice-parameters object, for what the individual
                values cannot set — e.g. {"reverb_preset": "cathedral",
                "distortion_preset": "speechRadioTower", "distortion": 0.5}
                (names from list_voice_presets). Keys: pitch_cents, rate,
                brightness, throat, distortion, distortion_preset, reverb,
                reverb_preset, gain_db; missing keys are neutral.
            save_path: Where to write the WAV. Defaults to a temporary file.
        """
        _check_parameters(parameters, VOICE_PARAMETERS)
        phone = get_connection()
        await phone.require(ROUTES["transform_voice"])
        result = await _post_effect(
            phone,
            "/v1/voice/transform",
            audio,
            "audio",
            parameters,
            _voice_params(
                preset, pitch_cents, rate, brightness, throat, distortion, reverb, gain_db
            ),
        )
        return _save_audio(result, save_path, {"preset": preset})

    @mcp.tool(tags={"voice-fx"}, annotations={"readOnlyHint": True})
    async def analyze_voice(audio: str) -> dict:
        """Measure the acoustic profile of a voice — pitch register and brightness.

        Returns median/low/high F0, spectral centroid and the voiced ratio.
        A `voiced_ratio` below 0.1 means there was too little voiced speech for
        the pitch estimate to be trusted — say so rather than reporting the
        number as fact.

        Args:
            audio: A local file path, an http(s) URL, or base64-encoded audio.
        """
        phone = get_connection()
        await phone.require(ROUTES["analyze_voice"])
        data, content_type = await resolve_media(audio, "audio")
        return await phone.post_raw("/v1/voice/analyze", data, content_type)

    @mcp.tool(tags={"voice-fx"}, output_schema=None)
    async def respeak_audio(
        audio: str,
        voice: str | None = None,
        locale: str | None = None,
        parameters: dict | None = None,
        save_path: str | None = None,
    ) -> dict:
        """Transcribe a clip and speak it back through a different system voice.

        A genuinely different speaker, at the cost of the original prosody.
        Returns the recognised text plus the path to the new WAV.

        Args:
            audio: A local file path, an http(s) URL, or base64-encoded audio.
            voice: A voice identifier from list_voices, or a BCP-47 language tag.
                Defaults to a system voice in the recognition locale's language
                (set locale for a non-English clip; en-US if no voice speaks it).
            locale: Recognition locale, e.g. "en-US" or a bare "da". Defaults to en-US.
            parameters: Voice-changer effects applied after synthesis — the same
                object as transform_voice's parameters, e.g. {"pitch_cents": -300}.
            save_path: Where to write the WAV. Defaults to a temporary file.
        """
        _check_parameters(parameters, VOICE_PARAMETERS)
        phone = get_connection()
        await phone.require(ROUTES["respeak_audio"])
        result = await phone.post_json(
            "/v1/voice/respeak",
            {
                "audio_base64": await _b64(audio, "audio"),
                "voice": voice,
                "locale": locale,
                "parameters": parameters,
            },
        )
        return _save_audio(result, save_path, {"text": result.get("text")})

    # ----------------------------------------------------------------- face

    @mcp.tool(tags={"face-fx"}, annotations={"readOnlyHint": True})
    async def list_face_presets() -> dict:
        """List the face-changer presets and style names.

        Pass a `style` from this list to transform_face rather than guessing —
        an unknown name is rejected.
        """
        phone = get_connection()
        await phone.require(ROUTES["list_face_presets"])
        return await phone.get("/v1/face/presets")

    @mcp.tool(tags={"face-fx"}, output_schema=None)
    async def transform_face(
        image: str,
        preset: str | None = None,
        eye_size: float | None = None,
        nose_width: float | None = None,
        mouth_size: float | None = None,
        chin_length: float | None = None,
        face_width: float | None = None,
        swirl: float | None = None,
        smoothing: float | None = None,
        warmth: float | None = None,
        style: str | None = None,
        style_amount: float | None = None,
        mask_to_face: bool | None = None,
        parameters: dict | None = None,
        format: str = "png",
        save_path: str | None = None,
    ) -> list:
        """Reshape and restyle the faces in a photo.

        Finding no face is a normal outcome, not a failure: the image comes back
        unchanged with `faces: 0`. Report that as "no face found" rather than as
        an error.

        Settings layer: `preset` first, then `parameters` replaces it
        wholesale, then any individual value overrides both. Every number is
        clamped by the phone. Geometry controls are signed and
        centred on 0, so 0 is always identity.

        Args:
            image: A local file path, an http(s) URL, or base64-encoded image data.
            preset: A preset id from list_face_presets, e.g. "cartoon", "beauty".
            eye_size: -1 to 1.
            nose_width: -1 to 1.
            mouth_size: -1 to 1.
            chin_length: -1 to 1.
            face_width: -1 to 1.
            swirl: -1 to 1.
            smoothing: Skin smoothing, 0-1. With several faces, smoothing and
                the crystallize/pixellate/bloom styles are sized from the
                largest face.
            warmth: -1 to 1.
            style: A style from list_face_presets, e.g. "comic", "pixellate".
            style_amount: Crossfade to the styled result, 0-1.
            mask_to_face: Keep the background untouched (default true).
            parameters: A full face-parameters object, for what the individual
                values cannot set — brightness and saturation (-1 to 1),
                mask_feather (0-1), mask_expand (-0.3 to 0.6) — plus any of the
                fields above, e.g. {"style": "noir", "mask_feather": 0.4}.
                Missing keys are identity.
            format: "png" (default) or "jpeg" — JPEG is typically 5-10x smaller.
            save_path: Optional path to also write the resulting image to disk.
        """
        _check_parameters(parameters, FACE_PARAMETERS)
        phone = get_connection()
        await phone.require(ROUTES["transform_face"])
        result = await _post_effect(
            phone,
            "/v1/face/transform",
            image,
            "image",
            parameters,
            {
                "preset": preset,
                "eye_size": eye_size,
                "nose_width": nose_width,
                "mouth_size": mouth_size,
                "chin_length": chin_length,
                "face_width": face_width,
                "swirl": swirl,
                "smoothing": smoothing,
                "warmth": warmth,
                "style": style,
                "style_amount": style_amount,
                "mask_to_face": mask_to_face,
                "format": format,
            },
        )
        envelope = result.get("result", {})
        image_data, image_type = decode_envelope(envelope)
        summary = {
            "faces": result.get("faces", 0),
            "image": result.get("image"),
            "bytes": len(image_data),
            "content_type": image_type,
        }
        if result.get("faces", 0) == 0:
            summary["note"] = "No face was found; the image is unchanged."
        if save_path:
            summary["saved_to"] = save_bytes(image_data, save_path)
        return [Image(data=image_data, format=image_format(image_type)), summary]
