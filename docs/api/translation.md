# Translation

Part of the [Sidecar ML HTTP API reference](../API.md).

Fully offline translation via Apple's Translation framework. Language pairs
are downloaded **on the phone** (Sidecar ML app → Settings → Translation);
a pair that is supported but not downloaded answers `503` with that hint.

### `GET /v1/translation/languages`

All supported languages; optionally check one pair's install state.

| Query | Default | Notes |
|---|---|---|
| `target` | — | With `target` set, the response adds `pair_status` (an empty or whitespace-only value means none) |
| `source` | auto | Only meaningful together with `target`; empty or whitespace-only means none |

```bash
curl 'http://PHONE:8080/v1/translation/languages?source=en&target=de'
```

```json
{ "languages": ["ar", "de", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "ru", "th", "tr", "uk", "vi", "zh"], "pair_status": "installed" }
```

`pair_status` is `installed` (ready), `supported` (needs download on the
phone) or `unsupported`. Without `target` the field is omitted. Without
`source` there is no pair to check: `pair_status` then only says whether the
target language is known (`supported`) or not (`unsupported`), never
`installed`. Pass both for a real pair check.

**Python:** `phone.translation_languages(source="en", target="de")`

### `POST /v1/translation/translate`

Translates one text or a batch in a single request.

| Body field | Type | Notes |
|---|---|---|
| `text` | string | One text — or use `texts` |
| `texts` | array of strings | Batch of up to 100 |
| `source` | string | Source language. Omit (or send empty / whitespace-only) to auto-detect (see below) |
| `target` | string, **required** | Target language (empty or whitespace-only → `400`) |

```bash
curl http://PHONE:8080/v1/translation/translate -H 'Content-Type: application/json' -d '{
  "texts": ["Good morning", "See you tonight"], "target": "de"
}'
```

```json
{
  "translations": [
    { "text": "Guten Morgen" },
    { "text": "Bis heute Abend" }
  ]
}
```

`translations` preserves input order. Blank texts (empty or whitespace only)
come back unchanged and are never sent to the translator; with only blank texts
and no `source`, the phone skips detection and the language-pair check (a
sent `source` is still checked). Each item carries the translated
`text`. (A `detected_source` field is defined in the schema for reporting
auto-detected source languages, but current builds do not populate it.)

Errors:

| Status / `code` | Meaning |
|---|---|
| `400 bad_request` | Neither `text` nor `texts`, more than 100 texts, an empty `target`, or an unsupported `source`→`target` pair (given or detected) |
| `503 capability_unavailable` | Pair supported but not downloaded — download it in the app (Settings → Translation) |
| `503 capability_unavailable` | Translation not supported on this device |
| `503 capability_unavailable` | "Translation timed out" — no answer within 110 s |

The pair is checked before anything is translated, so a pair that is not
downloaded answers `503` at once instead of waiting. Without `source`, the
phone detects the language of each text (the first 32 non-blank texts, the
first 1,000 characters of each; blank texts are ignored). When they all clearly agree on one language, it checks
that pair:

- Installed: the texts are translated, each one's language detected as before.
- Not downloaded: `503`, naming the pair (e.g. `da→de`) and where to download
  it; the message also gives the detected language.
- Unsupported: `400`, naming the pair.

If any text's language can't be detected with confidence (very short text,
numbers), the texts are in different languages, or they are already in the
target language, the pair is not checked up front: the phone works it out
while translating, and a pair that is not downloaded then ends in `503`
"Translation timed out" after up to 110 s. Pass `source` for a fast, specific
error in every case.

**Python:** `phone.translate("Good morning", target="de")` → `"Guten Morgen"`
