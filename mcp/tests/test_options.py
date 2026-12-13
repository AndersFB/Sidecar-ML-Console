"""Each documented per-route option reaches the phone in the right place.

The API reference (docs/api/*.md) fixes whether an option travels as a query
parameter or a JSON field; these tests read what the fake phone received.
"""

from __future__ import annotations

import base64
import json

import pytest
from fastmcp.exceptions import ToolError


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def _payload(result):
    if result.structured_content is not None:
        return result.structured_content
    for block in reversed(result.content):
        if getattr(block, "text", None):
            payload = json.loads(block.text)
            return payload[0] if isinstance(payload, list) and len(payload) == 1 else payload
    raise AssertionError("no JSON block in tool result")


def _last(phone_state, path: str) -> dict:
    return [r for r in phone_state.received if r["path"] == path][-1]


# ---------------------------------------------------------------- vision


async def test_barcode_symbologies_are_a_query_filter(client, png_bytes, phone_state):
    await client.call_tool(
        "read_barcodes", {"image": _b64(png_bytes), "symbologies": "qr,ean13"}
    )
    assert _last(phone_state, "/v1/vision/barcodes")["query"] == {"symbologies": "qr,ean13"}


async def test_barcodes_send_no_filter_by_default(client, png_bytes, phone_state):
    await client.call_tool("read_barcodes", {"image": _b64(png_bytes)})
    assert _last(phone_state, "/v1/vision/barcodes")["query"] == {}


async def test_unknown_symbology_surfaces_the_phones_400(client, png_bytes):
    with pytest.raises(ToolError, match="Unknown symbologies"):
        await client.call_tool(
            "read_barcodes", {"image": _b64(png_bytes), "symbologies": "qr,nope"}
        )


async def test_background_mode_and_crop_are_query(client, png_bytes, phone_state):
    await client.call_tool(
        "remove_background", {"image": _b64(png_bytes), "mode": "mask", "crop": True}
    )
    assert _last(phone_state, "/v1/vision/subject-mask")["query"] == {
        "mode": "mask", "crop": "true"}


async def test_document_correct_false_returns_corners_only(client, png_bytes, phone_state):
    result = await client.call_tool(
        "scan_document", {"image": _b64(png_bytes), "correct": False}
    )
    assert _last(phone_state, "/v1/vision/document")["query"] == {
        "correct": "false", "format": "png"}
    assert [type(b).__name__ for b in result.content] == ["TextContent"]
    assert _payload(result)["detected"] is True


# ----------------------------------------------------------- audio/speech


async def test_sound_window_and_top_k_are_query(client, wav_bytes, phone_state):
    await client.call_tool(
        "classify_sound", {"audio": _b64(wav_bytes), "window": 3.0, "top_k": 2}
    )
    query = _last(phone_state, "/v1/sound/classify")["query"]
    assert float(query["window"]) == 3.0
    assert query["top_k"] == "2"


async def test_speak_rate_and_pitch_are_json_fields(client, tmp_path, phone_state):
    await client.call_tool(
        "speak_text",
        {"text": "hi", "rate": 0.3, "pitch": 1.5, "save_path": str(tmp_path / "s.wav")},
    )
    body = _last(phone_state, "/v1/speech/speak")["body"]
    assert body == {"text": "hi", "rate": 0.3, "pitch": 1.5}


async def test_speak_omits_unset_rate_and_pitch(client, tmp_path, phone_state):
    await client.call_tool("speak_text", {"text": "hi", "save_path": str(tmp_path / "s.wav")})
    assert _last(phone_state, "/v1/speech/speak")["body"] == {"text": "hi"}


async def test_transcribe_download_is_query(client, wav_bytes, phone_state):
    await client.call_tool(
        "transcribe_audio", {"audio": _b64(wav_bytes), "locale": "da", "download": True}
    )
    assert _last(phone_state, "/v1/speech/transcribe")["query"] == {
        "locale": "da", "download": "true"}


# ------------------------------------------------------------------ chat


async def test_chat_returns_finish_reason_length_when_cut_off(client, phone_state):
    payload = _payload(await client.call_tool("phone_chat", {"prompt": "hi", "max_tokens": 2}))
    assert payload["finish_reason"] == "length"
    assert _last(phone_state, "/v1/chat/completions")["body"]["max_tokens"] == 2


async def test_chat_returns_finish_reason_stop(client):
    payload = _payload(await client.call_tool("phone_chat", {"prompt": "hi"}))
    assert payload["finish_reason"] == "stop"


# --------------------------------------------------------- effects params


async def test_voice_parameters_switch_to_the_json_body(client, wav_bytes, phone_state):
    await client.call_tool(
        "transform_voice",
        {"audio": _b64(wav_bytes), "preset": "giant", "pitch_cents": -200,
         "parameters": {"reverb_preset": "cathedral", "distortion": 0.4}},
    )
    sent = _last(phone_state, "/v1/voice/transform")
    assert sent["content_type"] == "application/json"
    assert sent["body"]["parameters"] == {"reverb_preset": "cathedral", "distortion": 0.4}
    assert base64.b64decode(sent["body"]["audio_base64"]) == wav_bytes
    # Query fields still override on top of the preset and parameters.
    assert sent["query"]["preset"] == "giant"
    assert float(sent["query"]["pitch_cents"]) == -200


async def test_voice_without_parameters_stays_a_raw_upload(client, wav_bytes, phone_state):
    await client.call_tool("transform_voice", {"audio": _b64(wav_bytes), "preset": "giant"})
    sent = _last(phone_state, "/v1/voice/transform")
    assert sent["content_type"] != "application/json"
    assert "body" not in sent


async def test_face_parameters_switch_to_the_json_body(client, png_bytes, phone_state):
    await client.call_tool(
        "transform_face",
        {"image": _b64(png_bytes), "eye_size": 0.5,
         "parameters": {"style": "noir", "mask_feather": 0.4, "saturation": -0.5}},
    )
    sent = _last(phone_state, "/v1/face/transform")
    assert sent["content_type"] == "application/json"
    assert sent["body"]["parameters"] == {
        "style": "noir", "mask_feather": 0.4, "saturation": -0.5}
    assert "image_base64" in sent["body"]
    assert float(sent["query"]["eye_size"]) == 0.5


async def test_respeak_parameters_are_a_json_field(client, tmp_path, wav_bytes, phone_state):
    await client.call_tool(
        "respeak_audio",
        {"audio": _b64(wav_bytes), "parameters": {"pitch_cents": -300},
         "save_path": str(tmp_path / "r.wav")},
    )
    assert _last(phone_state, "/v1/voice/respeak")["body"]["parameters"] == {
        "pitch_cents": -300}


@pytest.mark.parametrize(
    "tool, media_key, bad",
    [
        ("transform_voice", "audio", {"pitch": 1}),
        ("respeak_audio", "audio", {"reverbpreset": "x"}),
        ("transform_face", "image", {"eyes": 1}),
    ],
)
async def test_unknown_parameter_keys_fail_before_the_phone(
    client, png_bytes, wav_bytes, phone_state, tool, media_key, bad
):
    media = _b64(wav_bytes if media_key == "audio" else png_bytes)
    with pytest.raises(ToolError, match="Unknown parameters"):
        await client.call_tool(tool, {media_key: media, "parameters": bad})
    assert phone_state.received == []


async def test_unknown_effect_preset_name_surfaces_the_phones_400(client, wav_bytes):
    with pytest.raises(ToolError, match="Unknown reverb_preset"):
        await client.call_tool(
            "transform_voice",
            {"audio": _b64(wav_bytes), "parameters": {"reverb_preset": "stadium"}},
        )


async def test_face_transform_passes_the_output_format(client, png_bytes, phone_state):
    # The phone, the proxy and the docs offer png/jpeg; the tool always got PNG.
    await client.call_tool("transform_face", {"image": _b64(png_bytes), "format": "jpeg"})
    assert _last(phone_state, "/v1/face/transform")["query"]["format"] == "jpeg"
