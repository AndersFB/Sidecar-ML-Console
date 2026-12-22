# Audio analysis

Part of the [Sidecar ML HTTP API reference](../API.md).

Sound-event classification and song identification. Audio inputs follow the
shared binary convention (raw body or `{"audio_base64": "…"}`); accepted
containers are WAV, M4A/AAC, MP3, AIFF, CAF and FLAC (browser webm/opus is
not decodable).

### `POST /v1/sound/classify`

Detects ~300 everyday sounds (speech, music, sirens, animals, appliances, …)
over sliding windows of the clip.

| Query | Default | Notes |
|---|---|---|
| `window` | `1.5` | Window length in seconds, clamped to 0.5–15; not a number → `400`. Windows overlap by 50%; a clip shorter than the window gets one window of its own length, and a final window always ends at the clip's end |
| `top_k` | `5` | Labels per window and in the summary, clamped to 1–20; not a whole number → `400` |

A request that times out or whose client hangs up stops the analysis, so the
next request is not turned away as busy (`429`).

```bash
curl 'http://PHONE:8080/v1/sound/classify?window=2' \
     -H 'Content-Type: audio/wav' --data-binary @clip.wav
```

```json
{
  "duration_s": 4.0,
  "top": [
    { "confidence": 0.912, "label": "dog_bark" },
    { "confidence": 0.208, "label": "dog" }
  ],
  "windows": [
    {
      "classifications": [
        { "confidence": 0.912, "label": "dog_bark" },
        { "confidence": 0.187, "label": "dog" }
      ],
      "end_s": 2.0,
      "start_s": 0.0
    },
    {
      "classifications": [{ "confidence": 0.208, "label": "dog" }],
      "end_s": 3.0,
      "start_s": 1.0
    },
    {
      "classifications": [{ "confidence": 0.164, "label": "dog" }],
      "end_s": 4.0,
      "start_s": 2.0
    }
  ]
}
```

A clip under 0.5 s (or with no audio) → `400` "The audio is too short to classify (at least 0.5 s)."; a file that opens but can't be read to the end → `400` "Could not read the audio — the file may be truncated or corrupt."

Per window: the top-K labels with confidence > 0.005, sorted descending.
`top` summarizes the clip — each label's best confidence across all windows,
sorted descending (equal confidences by label).
Undecodable audio → `400` with the container list.

**Python:** `phone.classify_sound("clip.wav")["top"]`

### `GET /v1/sound/labels`

Every class label the sound classifier can emit (~300, sorted).

```bash
curl http://PHONE:8080/v1/sound/labels
```

```json
{ "labels": ["accordion", "acoustic_guitar", "air_conditioner", "air_horn", "aircraft", "…"] }
```

**Python:** `phone.sound_labels()`

### `POST /v1/shazam/match`

Identifies a song via the Shazam catalog. The audio fingerprint is computed
on-device from the **first 12 seconds** of the clip (ShazamKit accepts
3–12 s; ~10 s is plenty); catalog matching is the one operation in this API
that needs internet.

```bash
curl http://PHONE:8080/v1/shazam/match -H 'Content-Type: audio/wav' --data-binary @clip.wav
```

```json
{
  "matched": true,
  "media": {
    "album": "Random Access Memories",
    "apple_music_url": "https://music.apple.com/…",
    "artist": "Daft Punk",
    "artwork_url": "https://is1-ssl.mzstatic.com/…",
    "offset_s": 42.5,
    "shazam_id": "605236711",
    "title": "Get Lucky"
  }
}
```

`offset_s` is where in the song the clip starts. Any `media` field the
catalog does not know is omitted. No match is a normal response —
`{ "matched": false }` — while network failure answers
`503 capability_unavailable`. A clip ShazamKit cannot fingerprint (shorter
than 3 s, silent, or not music) answers `400 bad_request`, and so does a file
that is truncated or corrupt.

**Python:** `phone.shazam("clip.wav")`
