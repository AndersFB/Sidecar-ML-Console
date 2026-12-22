/**
 * The complete HTTP API of the Sidecar ML iPhone server, as structured data
 * for the in-console API Reference page. Mirrors docs/API.md — when a server
 * endpoint changes, update both. `{{BASE}}` in examples is replaced with the
 * connected phone's address at render time.
 */

export interface EndpointDoc {
  method: 'GET' | 'POST';
  path: string;
  summary: string;
  /** Reachable without a bearer token even when auth is enabled. */
  noAuth?: boolean;
  /** Query parameters or JSON body fields worth calling out. */
  params?: { name: string; note: string }[];
  /** Compact example response (JSON). */
  response?: string;
  curl?: string;
  python?: string;
}

export interface EndpointGroup {
  title: string;
  note?: string;
  endpoints: EndpointDoc[];
}

export const API_REFERENCE: EndpointGroup[] = [
  {
    title: 'Server',
    note: 'Every service runs a bounded number of requests at once; a request that waits 10 s for a free slot gets 429 busy with Retry-After: 5 (seconds), and one whose response has not started after 120 s gets 504 timeout; an upload that stops sending bytes for 15 s gets 408 request_timeout. A missing or wrong bearer token gets 401 with WWW-Authenticate: Bearer realm="Sidecar ML" (the scheme is case-insensitive). A known path called with the wrong method gets 405 method_not_allowed with an Allow header listing its methods (after the token check).',
    endpoints: [
      {
        method: 'GET',
        path: '/',
        summary: 'Service info — what a browser or network scanner sees first.',
        noAuth: true,
        response: '{ "app": "Sidecar ML", "version": "1.0", "capabilities": "/v1/capabilities" }',
        curl: 'curl {{BASE}}/',
        python: 'phone.info()',
      },
      {
        method: 'GET',
        path: '/health',
        summary: 'Liveness probe with uptime. Use this to test reachability.',
        noAuth: true,
        response: '{ "status": "ok", "app": "Sidecar ML", "version": "1.0", "uptime_s": 12.5 }',
        curl: 'curl {{BASE}}/health',
        python: 'phone.health()',
      },
      {
        method: 'GET',
        path: '/v1/capabilities',
        summary:
          'Every capability with live availability — unavailable ones include a human-readable reason (e.g. "Needs Apple Intelligence").',
        response:
          '[{ "id": "chat", "name": "Chat (On-Device LLM)", "category": "language",\n   "summary": "…", "requires_network": false, "available": false,\n   "reason": "This device does not support Apple Intelligence.",\n   "endpoints": ["POST /v1/chat/completions", "GET /v1/models"] }, …]\n// "reason" appears only when available is false; absent optional fields are omitted, not null',
        curl: 'curl {{BASE}}/v1/capabilities',
        python: 'phone.capabilities()',
      },
    ],
  },
  {
    title: 'Chat — OpenAI-compatible',
    note: 'Works with any OpenAI SDK: point base_url at {{BASE}}/v1 with any api_key. Requires an Apple Intelligence-capable iPhone.',
    endpoints: [
      {
        method: 'GET',
        path: '/v1/models',
        summary: 'OpenAI model list; contains "apple-fm" when Apple Intelligence is available, empty otherwise.',
        response: '{ "object": "list", "data": [{ "id": "apple-fm", "object": "model", "owned_by": "apple" }] }',
        curl: 'curl {{BASE}}/v1/models',
        python: 'phone.models()',
      },
      {
        method: 'POST',
        path: '/v1/chat/completions',
        summary:
          'OpenAI chat-completions shape against the on-device foundation model. Streaming uses SSE with chat.completion.chunk frames and a final data: [DONE]. Usage tokens are estimated.',
        params: [
          { name: 'messages', note: 'system / developer (same as system) / user / assistant; string or text-parts content; the last must be user and not blank (a system message last → 400)' },
          { name: 'temperature', note: 'sampling temperature, 0–2 (outside → 400)' },
          { name: 'max_tokens', note: 'at least 1 (0 or less → 400); also accepts max_completion_tokens, which wins' },
          { name: 'stream', note: 'true → Server-Sent Events' },
          { name: 'stream_options', note: '{"include_usage": true} → a last chunk with usage' },
          {
            name: 'tools / functions / stop / n ≠ 1 / tool_choice',
            note: 'not supported → 400 (tool_choice "required" or naming a function); empty values and tool_choice "none" / "auto" are fine',
          },
          {
            name: 'response_format',
            note: '{"type": "text"} (default), {"type": "json_object"} or {"type": "json_schema", "json_schema": {name, schema}} → guided generation. Schema subset: object, string, number, integer, boolean, string enum / const, array; $ref (pydantic nested models), anyOf / oneOf / allOf (e.g. Optional[X]), not, a non-string const and a list of types such as ["string", "null"] → 400. Any other type → 400. Streamed, guided JSON arrives as one delta when complete',
          },
          { name: 'top_p / seed / presence_penalty / frequency_penalty / user', note: 'accepted and ignored' },
          { name: 'logprobs', note: 'true → 400 (not supported)' },
          { name: 'model', note: 'accepted and ignored' },
        ],
        response:
          '{ "choices": [{ "message": { "role": "assistant", "content": "…" }, "finish_reason": "stop" }],\n  "usage": { "total_tokens": 42, "estimated": true } }\n// finish_reason "length" when the answer used the whole max_tokens budget (iOS 26.4+; else "stop")\n// errors: 400 context_length_exceeded (the message gives the window size), 400 content_filter, 400 unsupported_language, 429 busy\n// streaming: an error before the first token is a real HTTP status, after it an in-band error frame',
        curl:
          "curl {{BASE}}/v1/chat/completions -H 'Content-Type: application/json' -d '{\n  \"messages\": [{\"role\": \"user\", \"content\": \"Two-line poem about lighthouses.\"}]\n}'",
        python:
          'phone.chat("Two-line poem about lighthouses.")\n\n# or with the official OpenAI SDK:\nfrom openai import OpenAI\nllm = OpenAI(base_url="{{BASE}}/v1", api_key="unused")\nllm.chat.completions.create(model="apple-fm",\n    messages=[{"role": "user", "content": "Hi!"}])',
      },
    ],
  },
  {
    title: 'Vision',
    note: 'Send the image as a raw body (Content-Type: image/jpeg, image/png, …) or as JSON {"image_base64": "…"}. All coordinates are pixels with the origin at the top-left; EXIF orientation is applied server-side. Responses echo image {width, height}. Binary outputs default to a JSON envelope {content_type, data_base64}; send Accept: image/png for raw bytes. An unknown option value or an out-of-range number → 400; images over 100 megapixels → 413 image_too_large (50 megapixels for subject-mask and document with correct=true, which render a full-size result; a 48 MP phone photo fits).',
    endpoints: [
      {
        method: 'POST',
        path: '/v1/vision/ocr',
        summary: 'Text recognition — full text plus per-line boxes and confidence.',
        params: [
          { name: 'level', note: 'accurate (default) | fast' },
          { name: 'languages', note: 'comma-separated, e.g. en-US,da' },
          { name: 'correction', note: 'language correction, default true; false turns it off (not a boolean → 400)' },
        ],
        response:
          '{ "text": "…", "lines": [{ "text": "…", "confidence": 0.98,\n  "box_px": { "x": 12, "y": 40, "width": 320, "height": 24 } }],\n  "image": { "width": 1200, "height": 900 } }',
        curl: "curl {{BASE}}/v1/vision/ocr -H 'Content-Type: image/jpeg' --data-binary @receipt.jpg",
        python: 'phone.ocr("receipt.jpg")["text"]',
      },
      {
        method: 'POST',
        path: '/v1/vision/barcodes',
        summary: 'QR / EAN / Code128 / … payloads with bounding boxes.',
        params: [{ name: 'symbologies', note: 'restrict, e.g. qr,ean13 — an unknown name → 400; empty means all' }],
        response: '{ "barcodes": [{ "symbology": "qr", "payload": "https://…", "box_px": { … } }] }',
        curl: "curl {{BASE}}/v1/vision/barcodes -H 'Content-Type: image/png' --data-binary @code.png",
        python: 'phone.barcodes("code.png")',
      },
      {
        method: 'POST',
        path: '/v1/vision/classify',
        summary: 'Whole-image classification against the built-in ~1000-class taxonomy.',
        params: [
          { name: 'top_k', note: 'default 10, 1–100' },
          { name: 'min_confidence', note: '0–1, default 0.05 (outside → 400)' },
        ],
        response: '{ "classifications": [{ "label": "espresso", "confidence": 0.83 }, …] }',
        curl: "curl '{{BASE}}/v1/vision/classify?top_k=5' -H 'Content-Type: image/jpeg' --data-binary @photo.jpg",
        python: 'phone.classify("photo.jpg", top_k=5)',
      },
      {
        method: 'POST',
        path: '/v1/vision/feature-print',
        summary: 'Image embedding vector for similarity search / clustering.',
        response: '{ "embedding": [0.12, -0.4, …], "element_count": 768 }',
        curl: "curl {{BASE}}/v1/vision/feature-print -H 'Content-Type: image/jpeg' --data-binary @photo.jpg",
        python: 'phone.feature_print("photo.jpg")',
      },
      {
        method: 'POST',
        path: '/v1/vision/similarity',
        summary: 'Distance between two images (lower = more similar). JSON body only.',
        params: [
          { name: 'image_a_base64', note: 'first image' },
          { name: 'image_b_base64', note: 'second image' },
        ],
        response: '{ "distance": 0.61, "similarity_hint": "very similar" }' +
          '\n// similarity_hint: near duplicate | very similar | related | different',
        curl:
          'curl {{BASE}}/v1/vision/similarity -H \'Content-Type: application/json\' -d \'{\n  "image_a_base64": "…", "image_b_base64": "…"\n}\'',
        python: 'phone.similarity("a.jpg", "b.jpg")',
      },
      {
        method: 'POST',
        path: '/v1/vision/subject-mask',
        summary: 'Background removal — returns the cutout (or mask) as PNG.',
        params: [
          { name: 'mode', note: 'cutout (default) | mask' },
          { name: 'crop', note: 'true → crop to subject bounds' },
        ],
        response: '{ "content_type": "image/png", "data_base64": "…", "width": 480, "height": 640 }',
        curl:
          "curl {{BASE}}/v1/vision/subject-mask -H 'Content-Type: image/jpeg' -H 'Accept: image/png' \\\n     --data-binary @photo.jpg -o cutout.png",
        python: 'phone.remove_background("photo.jpg", "cutout.png")',
      },
      {
        method: 'POST',
        path: '/v1/vision/person-segmentation',
        summary: 'Person mask as PNG.',
        params: [{ name: 'quality', note: 'fast | balanced (default) | accurate' }],
        response: '{ "content_type": "image/png", "data_base64": "…", "width": 480, "height": 640 }',
        curl:
          "curl '{{BASE}}/v1/vision/person-segmentation?quality=accurate' \\\n     -H 'Content-Type: image/jpeg' -H 'Accept: image/png' --data-binary @photo.jpg -o mask.png",
        python: 'phone.person_segmentation("photo.jpg", "mask.png", quality="accurate")',
      },
      {
        method: 'POST',
        path: '/v1/vision/faces',
        summary: 'Face boxes with roll / yaw / pitch (degrees) and landmark points per region.',
        response:
          '{ "faces": [{ "box_px": { … }, "roll_deg": 2.1, "yaw_deg": -8.0, "pitch_deg": 1.2,\n  "landmarks": { "left_eye": [{ "x": …, "y": … }], … } }] }',
        curl: "curl {{BASE}}/v1/vision/faces -H 'Content-Type: image/jpeg' --data-binary @group.jpg",
        python: 'phone.faces("group.jpg")',
      },
      {
        method: 'POST',
        path: '/v1/vision/body-pose',
        summary: 'Body-pose joints per detected person.',
        response: '{ "persons": [{ "joints": { "left_wrist": { "x": 512, "y": 640, "confidence": 0.9 }, … } }] }',
        curl: "curl {{BASE}}/v1/vision/body-pose -H 'Content-Type: image/jpeg' --data-binary @photo.jpg",
        python: 'phone.body_pose("photo.jpg")',
      },
      {
        method: 'POST',
        path: '/v1/vision/hand-pose',
        summary: 'Hand joints with chirality (left / right) per detected hand.',
        params: [{ name: 'max_hands', note: 'default 2, 1–10' }],
        response: '{ "hands": [{ "chirality": "right", "joints": { "index_tip": { "x": …, "y": …, "confidence": … }, … } }] }',
        curl: "curl {{BASE}}/v1/vision/hand-pose -H 'Content-Type: image/jpeg' --data-binary @hand.jpg",
        python: 'phone.hand_pose("hand.jpg")',
      },
      {
        method: 'POST',
        path: '/v1/vision/document',
        summary: 'Document detection — quad corners plus a perspective-corrected scan (PNG or JPEG).',
        params: [
          { name: 'correct', note: 'true (default) → include corrected scan' },
          {
            name: 'format',
            note: 'png (default) | jpeg — JPEG is typically 5-10x smaller for photographed documents',
          },
        ],
        response:
          '{ "detected": true, "confidence": 0.97,\n  "quad_px": [{ "x": …, "y": … }, … 4 corners],\n  "corrected": { "content_type": "image/png", "data_base64": "…", "width": …, "height": … } }\n// Accept: image/jpeg with format=jpeg → raw scan bytes instead of the JSON envelope\n// (JSON regardless of Accept when no document / correct=false — check Content-Type)',
        curl:
          "curl '{{BASE}}/v1/vision/document?format=jpeg' -H 'Content-Type: image/jpeg' \\\n     -H 'Accept: image/jpeg' --data-binary @paper.jpg -o scan.jpg",
        python: 'phone.scan_document("paper.jpg", out="scan.jpg", format="jpeg")',
      },
    ],
  },
  {
    title: 'Face effects',
    note: 'Landmark-anchored reshaping, skin/colour adjustment and stylize filters. Image in: raw body or JSON {"image_base64": "…"}. Needs CoreML-backed Vision, so this reports unavailable on the simulator.',
    endpoints: [
      {
        method: 'GET',
        path: '/v1/face/presets',
        summary: 'Preset table and style names — the same data the app’s picker reads.',
        response:
          '{ "presets": [{ "id": "cartoon", "name": "Cartoon", "parameters": { … } }],\n  "styles": ["none", "comic", "crystallize", "pixellate", "posterize", "thermal", "xray", "noir", "bloom"] }',
        curl: 'curl {{BASE}}/v1/face/presets',
        python: 'phone.face_presets()',
      },
      {
        method: 'POST',
        path: '/v1/face/transform',
        summary:
          'Reshape and restyle every face in a photo. Zero faces is a normal outcome — the image comes back untouched with "faces": 0. Images over 50 megapixels → 413 image_too_large (a 48 MP phone photo fits).',
        params: [
          { name: 'preset', note: 'query or JSON — applied first; "parameters" replaces it, query fields override both' },
          { name: 'eye_size / nose_width / mouth_size / chin_length / face_width / swirl', note: 'query or JSON "parameters" — −1…1, 0 is identity; numbers are clamped, a non-number query value → 400' },
          { name: 'smoothing', note: 'query or JSON "parameters" — 0…1; a non-number query value → 400' },
          { name: 'warmth', note: 'query or JSON "parameters" — −1…1; a non-number query value → 400' },
          { name: 'brightness / saturation', note: 'JSON "parameters" only — −1…1' },
          { name: 'style / style_amount', note: 'query or JSON "parameters" — see /v1/face/presets (unknown style → 400); amount 0…1, a non-number query value → 400' },
          { name: 'mask_to_face', note: 'query or JSON "parameters" — true (default) composites through a face-shaped mask so the background is untouched; a query value other than true/false/1/0/yes/no → 400' },
          { name: 'mask_feather / mask_expand', note: 'JSON "parameters" only — mask edge softness 0…1, mask growth −0.3…0.6' },
          { name: 'format', note: 'query only — png (default) | jpeg' },
        ],
        response:
          '{ "image": { "width": 1200, "height": 1600 }, "faces": 1,\n  "result": { "content_type": "image/png", "data_base64": "…", "width": 1200, "height": 1600 } }\n// Accept: image/png returns the raw bytes instead',
        curl:
          "curl '{{BASE}}/v1/face/transform?preset=cartoon' -H 'Content-Type: image/jpeg' \\\n     -H 'Accept: image/png' --data-binary @portrait.jpg -o cartoon.png",
        python: 'phone.face_transform("portrait.jpg", preset="cartoon")',
      },
      {
        method: 'GET',
        path: '/v1/face/stream',
        summary:
          'WebSocket. Send JPEG frames as binary; transformed JPEGs come back. Text frames carry JSON control, so the effect retunes mid-stream without interrupting the video.',
        params: [
          { name: '{"type":"parameters","parameters":{…}}', note: 'retune the effect — changes only the fields sent, the rest keep their current values; null resets a field to neutral (how to clear a style); unknown style or wrong type → error frame, nothing changes' },
          { name: 'token', note: 'query fallback — a browser cannot set headers on a WebSocket handshake' },
        ],
        response:
          '// server → client text frames\n{ "type": "ready", "session": "…" }\n{ "type": "error", "message": "Another client is already streaming face." }\n// one face stream at a time; 30s of silence closes it',
        curl: 'websocat ws://<phone-ip>:8080/v1/face/stream',
        python: '# see phone.face_stream() in examples/python/client.py',
      },
      {
        method: 'GET',
        path: '/v1/face/broadcast',
        summary:
          "The phone's own camera, transformed on-device, as MJPEG. Plays in a bare <img src>, VLC or ffplay.",
        params: [
          { name: 'preset', note: 'plus the same per-field query overrides as /v1/face/transform' },
          { name: 'token', note: 'query fallback — <img src> cannot send headers' },
        ],
        response:
          '// multipart/x-mixed-replace; boundary=sidecarmlframe\n// 403 forbidden until Settings → Allow broadcasts is on (off by default)\n// 503 when the app is not supplying capture',
        curl: 'ffplay {{BASE}}/v1/face/broadcast',
        python: 'phone.face_broadcast(preset="cartoon")',
      },
    ],
  },
  {
    title: 'Image generation',
    note: 'Image Playground on the phone — requires an Apple Intelligence-capable iPhone (otherwise 503).',
    endpoints: [
      {
        method: 'POST',
        path: '/v1/images/generations',
        summary: 'Generate 1–4 images from a prompt (OpenAI images response shape).',
        params: [
          { name: 'prompt', note: 'required; blank → 400' },
          { name: 'n', note: '1–4, default 1; outside that range → 400 (not clamped)' },
          { name: 'style', note: 'animation | illustration | sketch (see /v1/images/styles)' },
        ],
        response: '{ "created": 1730000000, "data": [{ "b64_json": "…" }] }',
        curl:
          'curl {{BASE}}/v1/images/generations -H \'Content-Type: application/json\' -d \'{\n  "prompt": "a lighthouse at dusk", "style": "illustration"\n}\'',
        python: 'phone.generate_image("a lighthouse at dusk", style="illustration")',
      },
      {
        method: 'GET',
        path: '/v1/images/styles',
        summary: 'Generation styles available on this device.',
        response: '{ "styles": ["animation", "illustration", "sketch"] }',
        curl: 'curl {{BASE}}/v1/images/styles',
        python: 'phone.image_styles()',
      },
      {
        method: 'POST',
        path: '/v1/images/stylize',
        summary:
          'Restyle a photo of a person — an illustrated or animated version of them. The generative counterpart to /v1/face/transform, which instead edits the real photograph.',
        params: [
          { name: 'image_base64', note: 'required' },
          { name: 'prompt', note: 'optional text concept layered on top of the photo; blank counts as none' },
          { name: 'n', note: '1–4, default 1; outside that range → 400 (not clamped)' },
          { name: 'style', note: 'see /v1/images/styles' },
        ],
        response: '{ "created": 1730000000, "data": [{ "b64_json": "…" }] }',
        curl:
          'curl {{BASE}}/v1/images/stylize -H \'Content-Type: application/json\' -d \'{\n  "image_base64": "…", "style": "illustration"\n}\'',
        python: 'phone.stylize_image("portrait.jpg", style="illustration")',
      },
    ],
  },
  {
    title: 'Speech',
    note: 'Audio in: raw body (audio/wav, audio/m4a, …) or JSON {"audio_base64": "…"}. Accepted containers: WAV, M4A/AAC, MP3, AIFF, CAF, FLAC. Browser-recorded webm/opus is NOT decodable — record to WAV.',
    endpoints: [
      {
        method: 'POST',
        path: '/v1/speech/speak',
        summary: 'Text-to-speech — returns a WAV envelope.',
        params: [
          { name: 'text', note: 'required, up to 5000 characters; empty, whitespace-only or nothing to speak (…, ---) → 400' },
          { name: 'voice', note: 'voice identifier (see /v1/speech/voices) or a BCP-47 language code' },
          { name: 'rate', note: '0–1, default ≈0.5' },
          { name: 'pitch', note: '0.5–2, default 1' },
        ],
        response: '{ "content_type": "audio/wav", "data_base64": "…", "duration_s": 1.8, "sample_rate": 22050 }',
        curl:
          'curl {{BASE}}/v1/speech/speak -H \'Content-Type: application/json\' \\\n     -H \'Accept: audio/wav\' -d \'{"text": "Hello from my iPhone"}\' -o hello.wav',
        python: 'phone.speak("Hello from my iPhone", "hello.wav")',
      },
      {
        method: 'GET',
        path: '/v1/speech/voices',
        summary: 'All installed voices, including Personal Voice when authorized in the app.',
        response:
          '{ "voices": [{ "identifier": "com.apple.voice.compact.en-US.Samantha", "name": "Samantha",\n  "language": "en-US", "quality": "default", "is_personal": false, "is_novelty": false }] }',
        curl: 'curl {{BASE}}/v1/speech/voices',
        python: 'phone.voices()',
      },
      {
        method: 'POST',
        path: '/v1/speech/transcribe',
        summary: 'Fully on-device speech-to-text with timed segments.',
        params: [
          { name: 'locale', note: 'e.g. en-US (query or JSON field); a bare language (en) prefers an installed region, else its default region (en-US), else the alphabetically first supported region' },
          { name: 'download', note: 'query or JSON "download": true opts into fetching a missing language model (slow: a large model can outlast the 120 s limit → 504, then install it from the app); a query value that is not a boolean → 400' },
        ],
        response:
          '{ "text": "…", "locale": "en-US",\n  "segments": [{ "text": "…", "start_s": 0.0, "end_s": 2.4 }] }\n// 503 capability_unavailable → model not installed; retry with "download": true\n// empty locale → en-US; a code with no language part (e.g. "-") → 400',
        curl:
          "curl '{{BASE}}/v1/speech/transcribe?locale=en-US' -H 'Content-Type: audio/wav' --data-binary @clip.wav",
        python: 'phone.transcribe("clip.wav", locale="en-US")["text"]',
      },
      {
        method: 'GET',
        path: '/v1/speech/transcribe/locales',
        summary: 'Transcription languages — supported by the OS vs installed on this phone.',
        response: '{ "supported": ["en-US", "da-DK", …], "installed": ["en-US"] }',
        curl: 'curl {{BASE}}/v1/speech/transcribe/locales',
        python: 'phone.transcribe_locales()',
      },
    ],
  },
  {
    title: 'Voice effects',
    note: 'Pitch/timbre/character effects, acoustic analysis and re-speaking through a system voice. Plain DSP, so this capability is available on every device. Same audio containers as Speech.',
    endpoints: [
      {
        method: 'GET',
        path: '/v1/voice/presets',
        summary: 'Preset table plus the accepted distortion and reverb preset names.',
        response:
          '{ "presets": [{ "id": "giant", "name": "Giant", "parameters": { … } }],\n  "distortion_presets": ["multiDecimated1", …], "reverb_presets": ["smallRoom", …] }',
        curl: 'curl {{BASE}}/v1/voice/presets',
        python: 'phone.voice_presets()',
      },
      {
        method: 'POST',
        path: '/v1/voice/transform',
        summary: 'Apply the voice changer to a clip. Returns a WAV envelope.',
        params: [
          { name: 'preset', note: 'query or JSON — applied first; "parameters" replaces it, query fields override both' },
          { name: 'pitch_cents', note: '−2400…2400 (±1200 is an octave); every number is clamped, a non-number query value → 400' },
          { name: 'rate', note: '0.5…2 — also changes the output duration (at most 300 s, else 400); a non-number query value → 400' },
          { name: 'brightness / throat', note: '−1…1 spectral tilt and mid-band emphasis; a non-number query value → 400' },
          { name: 'distortion / reverb', note: '0…1 wet/dry (query or JSON "parameters"); a non-number query value → 400' },
          { name: 'distortion_preset / reverb_preset', note: 'JSON "parameters" only — names from /v1/voice/presets' },
          { name: 'gain_db', note: '−12…12; a non-number query value → 400' },
        ],
        response:
          '{ "content_type": "audio/wav", "data_base64": "…", "duration_s": 3.2, "sample_rate": 44100 }\n// Accept: audio/wav returns the raw bytes instead',
        curl:
          "curl '{{BASE}}/v1/voice/transform?preset=giant' -H 'Content-Type: audio/wav' \\\n     -H 'Accept: audio/wav' --data-binary @clip.wav -o giant.wav",
        python: 'phone.voice_transform("clip.wav", preset="giant")',
      },
      {
        method: 'POST',
        path: '/v1/voice/analyze',
        summary: 'Acoustic profile of a clip — median F0, range, spectral centroid and voiced ratio.',
        response:
          '{ "median_f0_hz": 118.4, "f0_low_hz": 96.2, "f0_high_hz": 151.0,\n  "spectral_centroid_hz": 1840.5, "voiced_ratio": 0.62, "duration_s": 4.1, "sample_rate": 44100 }\n// voiced_ratio below 0.1 means the F0 estimate is not trustworthy',
        curl:
          "curl {{BASE}}/v1/voice/analyze -H 'Content-Type: audio/wav' --data-binary @clip.wav",
        python: 'phone.voice_analyze("clip.wav")',
      },
      {
        method: 'POST',
        path: '/v1/voice/respeak',
        summary:
          'Transcribe the clip and speak it back through a system voice — a genuinely different speaker, at the cost of the original prosody.',
        params: [
          { name: 'audio_base64', note: 'required' },
          { name: 'voice', note: 'identifier or language from /v1/speech/voices; unknown → 400 before transcribing; default: a system voice in the recognition locale’s language — set locale for a non-English clip (en-US if none)' },
          { name: 'locale', note: 'recognition locale, transcribe rules; default en-US' },
          { name: 'parameters', note: 'voice-changer effects applied after synthesis' },
        ],
        response:
          '{ "content_type": "audio/wav", "data_base64": "…", "duration_s": 2.9,\n  "sample_rate": 22050, "text": "what the phone heard" }\n// Accept: audio/wav returns bytes only — the transcript is JSON-path-only',
        curl:
          'curl {{BASE}}/v1/voice/respeak -H \'Content-Type: application/json\' -d \'{\n  "audio_base64": "…", "voice": "com.apple.voice.compact.en-GB.Daniel"\n}\'',
        python: 'phone.voice_respeak("clip.wav", voice="…")',
      },
      {
        method: 'GET',
        path: '/v1/voice/stream',
        summary:
          'WebSocket. Send raw PCM16 LE mono chunks as binary; transformed chunks come back. Text frames carry JSON control, so the effect retunes mid-stream without interrupting the audio.',
        params: [
          { name: '{"type":"format","sample_rate":48000}', note: 'send before the first audio frame — the default is 44100' },
          { name: '{"type":"parameters","parameters":{…}}', note: 'retune the effect — changes only the fields sent, the rest keep their current values; null resets a field to neutral (how to clear a preset name); unknown preset name or wrong type → error frame, nothing changes' },
          { name: 'token', note: 'query fallback — a browser cannot set headers on a WebSocket handshake' },
        ],
        response:
          '// server → client text frames\n{ "type": "ready", "session": "…" }\n{ "type": "error", "message": "Another client is already streaming voice." }\n// one voice stream at a time; 30s of silence closes it',
        curl: 'websocat ws://<phone-ip>:8080/v1/voice/stream',
        python: '# see phone.voice_stream() in examples/python/client.py',
      },
      {
        method: 'GET',
        path: '/v1/voice/broadcast',
        summary:
          "The phone's own microphone, transformed on-device, as a streaming WAV. Plays in ffplay or VLC straight from the URL.",
        params: [
          { name: 'preset', note: 'plus the same per-field query overrides as /v1/voice/transform' },
          { name: 'token', note: 'query fallback — <audio src> cannot send headers' },
        ],
        response:
          '// audio/wav, sizes declared unknown and played until the socket closes\n// 403 forbidden until Settings → Allow broadcasts is on (off by default)\n// 503 when the app is not supplying capture',
        curl: 'ffplay {{BASE}}/v1/voice/broadcast?preset=robot',
        python: 'phone.voice_broadcast(preset="robot")',
      },
    ],
  },
  {
    title: 'Translation',
    note: 'Fully offline. Language pairs must be downloaded on the phone first (Sidecar ML app → Settings → Translation) — otherwise 503 with a hint.',
    endpoints: [
      {
        method: 'GET',
        path: '/v1/translation/languages',
        summary: 'Supported languages; add ?source=en&target=de to check one pair.',
        params: [{ name: 'source, target', note: 'optional pair check → pair_status: installed | supported | unsupported (target alone: never installed); an empty source means none' }],
        response: '{ "languages": ["en", "de", …], "pair_status": "installed" }',
        curl: "curl '{{BASE}}/v1/translation/languages?source=en&target=de'",
        python: 'phone.translation_languages(source="en", target="de")',
      },
      {
        method: 'POST',
        path: '/v1/translation/translate',
        summary: 'Translate one text or a batch.',
        params: [
          { name: 'text | texts', note: 'single string or array of up to 100; at most 10 000 characters each, 100 000 in total' },
          { name: 'source', note: 'optional — auto-detected per text when omitted or empty; if all texts share one language, a pair not downloaded is 503 at once' },
          { name: 'target', note: 'required; empty, unknown or the same as source → 400' },
        ],
        response: '{ "translations": [{ "text": "Guten Morgen" }] }',
        curl:
          'curl {{BASE}}/v1/translation/translate -H \'Content-Type: application/json\' -d \'{\n  "text": "Good morning", "target": "de"\n}\'',
        python: 'phone.translate("Good morning", target="de")',
      },
    ],
  },
  {
    title: 'Text (NaturalLanguage)',
    endpoints: [
      {
        method: 'POST',
        path: '/v1/nlp/analyze',
        summary: 'Language detection, sentiment, named entities and tokens in one call.',
        params: [
          { name: 'text', note: 'required' },
          { name: 'features', note: 'subset of ["language", "sentiment", "entities", "tokens"]; default all; case-insensitive, an unknown name or empty list → 400' },
          { name: 'entities start / end', note: 'UTF-16 offsets (what JavaScript slice() indexes by)' },
        ],
        response:
          '{ "language": "en", "language_hypotheses": [{ "language": "en", "confidence": 0.996 }], "sentiment": 0.6,\n  "entities": [{ "text": "Copenhagen", "type": "place", "start": 8, "end": 18 }],\n  "tokens": [{ "text": "loved", "lemma": "love", "pos": "Verb" }] }',
        curl:
          'curl {{BASE}}/v1/nlp/analyze -H \'Content-Type: application/json\' -d \'{\n  "text": "I loved Copenhagen last summer."\n}\'',
        python: 'phone.analyze_text("I loved Copenhagen last summer.")',
      },
      {
        method: 'POST',
        path: '/v1/nlp/embed',
        summary: 'Sentence embeddings for semantic search.',
        params: [{ name: 'text | texts', note: 'one string or an array of at most 256 strings, each up to 10 000 characters and 100 000 in total (more → 400)' }],
        response: '{ "embeddings": [[0.01, …]], "dimension": 512, "language": "en" }',
        curl:
          'curl {{BASE}}/v1/nlp/embed -H \'Content-Type: application/json\' -d \'{"texts": ["hello world"]}\'',
        python: 'phone.embed_text("hello world", "hi earth")',
      },
      {
        method: 'POST',
        path: '/v1/nlp/similarity',
        summary: 'Semantic distance between two texts (lower distance = closer).',
        params: [
          { name: 'text_a', note: 'first text, up to 10 000 characters' },
          { name: 'text_b', note: 'second text, up to 10 000 characters' },
        ],
        response: '{ "distance": 0.42, "cosine": 0.81 }',
        curl:
          'curl {{BASE}}/v1/nlp/similarity -H \'Content-Type: application/json\' -d \'{\n  "text_a": "cat", "text_b": "kitten"\n}\'',
        python: 'phone.text_similarity("cat", "kitten")',
      },
    ],
  },
  {
    title: 'Audio analysis',
    endpoints: [
      {
        method: 'POST',
        path: '/v1/sound/classify',
        summary: 'Sound-event classification over sliding windows (~300 classes).',
        params: [
          { name: 'window', note: 'window length in seconds, default 1.5, clamped to 0.5–15; not a number → 400; a shorter clip gets one whole-clip window, a clip under 0.5 s → 400' },
          { name: 'top_k', note: 'default 5, clamped to 1–20; not a whole number → 400' },
        ],
        response:
          '{ "duration_s": 4.0,\n  "windows": [{ "start_s": 0.0, "end_s": 1.5, "classifications": [{ "label": "dog_bark", "confidence": 0.8 }] }],\n  "top": [{ "label": "dog_bark", "confidence": 0.8 }] }',
        curl: "curl {{BASE}}/v1/sound/classify -H 'Content-Type: audio/wav' --data-binary @clip.wav",
        python: 'phone.classify_sound("clip.wav")["top"]',
      },
      {
        method: 'GET',
        path: '/v1/sound/labels',
        summary: 'All class labels the sound classifier can emit.',
        response: '{ "labels": ["air_conditioner", "air_horn", …] }',
        curl: 'curl {{BASE}}/v1/sound/labels',
        python: 'phone.sound_labels()',
      },
      {
        method: 'POST',
        path: '/v1/shazam/match',
        summary:
          'Identify a song via the Shazam catalog — the one endpoint that needs internet. Fingerprints the first 12 s (~10 s is plenty); a clip under 3 s, silent or not music → 400.',
        response:
          '{ "matched": true, "media": { "title": "…", "artist": "…", "album": "…",\n  "apple_music_url": "…", "artwork_url": "…", "offset_s": 32.1, "shazam_id": "605236711" } }',
        curl: "curl {{BASE}}/v1/shazam/match -H 'Content-Type: audio/wav' --data-binary @clip.wav",
        python: 'phone.shazam("clip.wav")',
      },
    ],
  },
];

/** Flat list of "METHOD /path" for completeness checks (tests). */
export const ALL_DOCUMENTED_ROUTES = API_REFERENCE.flatMap((group) =>
  group.endpoints.map((endpoint) => `${endpoint.method} ${endpoint.path}`),
);
