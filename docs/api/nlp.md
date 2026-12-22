# Text (NaturalLanguage)

Part of the [Sidecar ML HTTP API reference](../API.md).

Language detection, sentiment, named entities, tokenization and sentence
embeddings via Apple's NaturalLanguage framework. All three endpoints take
JSON bodies and are always available.

### `POST /v1/nlp/analyze`

One call for language, sentiment, entities and tokens — pick the features you
need.

| Body field | Type | Notes |
|---|---|---|
| `text` | string, **required** | Must not be empty |
| `features` | array | Subset of `["language", "sentiment", "entities", "tokens"]` (names are case-insensitive); default all. Only requested features appear in the response. An unknown name or an empty list → `400` listing the valid names |

```bash
curl http://PHONE:8080/v1/nlp/analyze -H 'Content-Type: application/json' -d '{
  "text": "I loved Copenhagen last summer."
}'
```

```json
{
  "entities": [
    { "end": 18, "start": 8, "text": "Copenhagen", "type": "place" }
  ],
  "language": "en",
  "language_hypotheses": [
    { "confidence": 0.996, "language": "en" },
    { "confidence": 0.002, "language": "da" }
  ],
  "sentiment": 0.6,
  "tokens": [
    { "lemma": "i", "pos": "Pronoun", "text": "I" },
    { "lemma": "love", "pos": "Verb", "text": "loved" },
    { "lemma": "copenhagen", "pos": "Noun", "text": "Copenhagen" },
    …
  ]
}
```

- `language` is the dominant language (BCP-47 language code), omitted when
  undetectable; `language_hypotheses` lists up to 3 candidates with
  confidence, sorted descending (equal confidences by language code).
- `sentiment` scores the text from −1 (negative) to 1 (positive) as the
  length-weighted average over all paragraphs (rounded to 3 decimals);
  omitted when no score is
  available.
- `entities` finds people, places and organizations (`type`: `person`,
  `place`, `organization`) with **UTF-16 code-unit offsets** into `text`
  (`start` inclusive, `end` exclusive) — the units JavaScript strings use,
  so `text.slice(start, end)` is the entity. An emoji or flag counts as 2 or
  4 units. In Python, slice the UTF-16 encoding:
  `text.encode("utf-16-le")[2 * start : 2 * end].decode("utf-16-le")`.
- `tokens` lists words and punctuation (whitespace is skipped) with `lemma` (dictionary form) and `pos` (Apple
  lexical classes like `Noun`, `Verb`, `Adjective`, `Pronoun`); either is
  omitted when unknown. How rich these are depends on the device's installed
  language assets.

**Python:** `phone.analyze_text("I loved Copenhagen last summer.")` ·
`entity_text(text, entity)` (from `client.py`) does the UTF-16 slice for you

### `POST /v1/nlp/embed`

Sentence embeddings for semantic search.

| Body field | Type | Notes |
|---|---|---|
| `text` | string | One text — or use `texts` |
| `texts` | array of strings | Batch, at most 256 texts and 100 000 characters in total per request; each text at most 10 000 characters |

```bash
curl http://PHONE:8080/v1/nlp/embed -H 'Content-Type: application/json' \
     -d '{"texts": ["hello world", "hi earth"]}'
```

```json
{ "dimension": 512, "embeddings": [[0.012, -0.104, …], [0.018, -0.096, …]], "language": "en" }
```

One language model serves the whole request: the language is auto-detected
from all texts joined (falling back to English), so batch texts of the same
language. Embeddings from the same model/language are mutually comparable.

Errors: `501 not_implemented` when the device has no sentence-embedding model
for the detected language; `400` when a text is blank (empty or whitespace
only; the message names it, e.g. `'texts[2]' must not be empty.`), when a text
cannot be embedded, when
`texts` has more than 256 items (checked before any work; the message names
the limit, e.g. `'texts' has 300 items; the limit is 256.`), or when a text
has more than 10 000 characters (the message names the field, e.g.
`'texts[3]' has 12000 characters; the limit is 10000.`), or when the texts
together have more than 100 000 characters (`The texts have 110000 characters
in total; the limit is 100000 per request.`). All limits are checked before
any work. A text is also
rejected above 40 000 UTF-16 units, which only matters for text built from
long combining or emoji sequences (400 000 for all texts together). Split a larger batch into several requests.

**Python:** `phone.embed_text("hello world", "hi earth")`

### `POST /v1/nlp/similarity`

Semantic distance between two texts, computed on their sentence embeddings.

| Body field | Type | Notes |
|---|---|---|
| `text_a` | string, **required** | First text, at most 10 000 characters |
| `text_b` | string, **required** | Second text, at most 10 000 characters |

```bash
curl http://PHONE:8080/v1/nlp/similarity -H 'Content-Type: application/json' -d '{
  "text_a": "cat", "text_b": "kitten"
}'
```

```json
{ "cosine": 0.81, "distance": 0.42 }
```

`distance` is Euclidean (lower = closer); `cosine` is cosine similarity
(higher = closer, omitted for zero-magnitude vectors). Both rounded to three
decimals.

A longer text → `400 bad_request` naming the field, e.g.
`'text_a' has 12000 characters; the limit is 10000.` A blank text → `400`
`'text_b' must not be empty.`

**Python:** `phone.text_similarity("cat", "kitten")`
