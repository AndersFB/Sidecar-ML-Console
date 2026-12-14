from __future__ import annotations

import pytest
from fastmcp.exceptions import ToolError

from sidecar_ml_mcp.media import MAX_BYTES, check_base64_body, sniff_content_type


def test_base64_json_body_is_checked_at_about_37_mb() -> None:
    # Before, only the raw 50 MB cap was checked: a 40 MB file went out and
    # came back as a 413 naming the 50 MB cap.
    check_base64_body(30 * 1_048_576)
    with pytest.raises(ToolError, match="adds a third"):
        check_base64_body(40 * 1_048_576)
    # Two images share one body (compare_images).
    with pytest.raises(ToolError):
        check_base64_body(20 * 1_048_576, 20 * 1_048_576)
    assert 4 * (37 * 1_048_576 // 3) < MAX_BYTES


@pytest.mark.parametrize("second", [0xF0, 0xF1, 0xF8, 0xF9])
def test_adts_aac_sniffed_like_the_phone(second: int) -> None:
    assert sniff_content_type(bytes([0xFF, second, 0x50, 0x80]) + bytes(12)) == "audio/aac"


def test_mp3_frames_still_mp3() -> None:
    assert sniff_content_type(bytes([0xFF, 0xFB, 0x90, 0x64]) + bytes(12)) == "audio/mpeg"
