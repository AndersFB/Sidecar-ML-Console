import { useState } from 'react';
import { api, envelopeToBlob } from '../api/client';
import { ImageDropzone, releasePickedImage, revivePickedImage, type PickedImage } from '../components/ImageDropzone';
import { ClearButton } from '../components/ConfirmButton';
import { Button, Card, ErrorBanner, Spinner } from '../components/Primitives';
import { useConnection } from '../state/ConnectionContext';
import { useLatestRequest } from '../utils/useLatestRequest';
import { isOneOf, usePersistentState } from '../utils/usePersistentState';
import { useStoredMediaUrl } from '../utils/useStoredMedia';
import { useStoredState } from '../utils/useStoredState';

export function SubjectMaskPanel() {
  const { config } = useConnection();
  const [image, setImage] = useStoredState<PickedImage | null>(
    'sidecar.subjectmask.image',
    null,
    revivePickedImage,
  );
  const [mode, setMode] = usePersistentState<'cutout' | 'mask'>(
    'sidecar.subjectmask.mode',
    'cutout',
    isOneOf<'cutout' | 'mask'>(['cutout', 'mask']),
  );
  const [resultUrl, setResult] = useStoredMediaUrl('sidecar.subjectmask.result');
  const { busy, run: request, invalidate } = useLatestRequest();
  const [error, setError] = useState<string | null>(null);
  const [inputKey, setInputKey] = useState(0);

  const clear = () => {
    invalidate();
    releasePickedImage(image);
    setImage(null);
    setResult(null);
    setError(null);
    setInputKey((key) => key + 1);
  };

  const run = async () => {
    if (!image) return;
    setError(null);
    await request(
      () => api.subjectMask(config, image.file, mode),
      (envelope) => setResult(envelopeToBlob(envelope)),
      (err) => setError(err instanceof Error ? err.message : String(err)),
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <ImageDropzone
        key={inputKey}
        preview={image?.previewUrl ?? null}
        onPick={(picked) => { invalidate(); setImage(picked); setResult(null); }}
      />
      <div className="flex items-center gap-3">
        <select
          aria-label="Output"
          value={mode}
          onChange={(event) => { invalidate(); setMode(event.target.value as 'cutout' | 'mask'); }}
          className="rounded-lg border border-line bg-navy/70 px-3 py-2 text-sm"
        >
          <option value="cutout">Cutout (transparent background)</option>
          <option value="mask">Mask only</option>
        </select>
        <Button onClick={() => void run()} disabled={!image || busy}>Lift subject</Button>
        <ClearButton onClear={clear} disabled={busy || (!image && !resultUrl && !error)} />
        {busy && <Spinner label="Segmenting…" />}
      </div>
      {error && <ErrorBanner message={error} />}

      {resultUrl && image && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Card title="Original">
            <img src={image.previewUrl} alt="Original" className="w-full rounded-lg" />
          </Card>
          <Card title="Result">
            <div
              className="rounded-lg"
              style={{
                background:
                  'repeating-conic-gradient(#1b2344 0% 25%, #131a32 0% 50%) 0 / 20px 20px',
              }}
            >
              <img src={resultUrl} alt="Subject cutout" className="w-full" />
            </div>
            <a href={resultUrl} download="subject.png" className="mt-2 inline-block text-xs text-cyan-a">
              Download PNG
            </a>
          </Card>
        </div>
      )}
    </div>
  );
}
