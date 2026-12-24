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

export function PersonSegPanel() {
  const { config } = useConnection();
  const [image, setImage] = useStoredState<PickedImage | null>(
    'sidecar.personseg.image',
    null,
    revivePickedImage,
  );
  const [quality, setQuality] = usePersistentState<string>(
    'sidecar.personseg.quality',
    'balanced',
    isOneOf(['fast', 'balanced', 'accurate']),
  );
  const [resultUrl, setResult] = useStoredMediaUrl('sidecar.personseg.result');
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
      () => api.personSegmentation(config, image.file, quality),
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
          aria-label="Quality"
          value={quality}
          onChange={(event) => { invalidate(); setQuality(event.target.value); }}
          className="rounded-lg border border-line bg-navy/70 px-3 py-2 text-sm"
        >
          <option value="fast">Fast</option>
          <option value="balanced">Balanced</option>
          <option value="accurate">Accurate</option>
        </select>
        <Button onClick={() => void run()} disabled={!image || busy}>Segment people</Button>
        <ClearButton onClear={clear} disabled={busy || (!image && !resultUrl && !error)} />
        {busy && <Spinner />}
      </div>
      {error && <ErrorBanner message={error} />}

      {resultUrl && image && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Card title="Original">
            <img src={image.previewUrl} alt="Original" className="w-full rounded-lg" />
          </Card>
          <Card title="Person mask">
            <img src={resultUrl} alt="Person segmentation mask" className="w-full rounded-lg" />
          </Card>
        </div>
      )}
    </div>
  );
}
