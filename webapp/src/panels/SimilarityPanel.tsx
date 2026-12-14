import { useState } from 'react';
import { api } from '../api/client';
import type { SimilarityResponse } from '../api/types';
import { ImageDropzone, releasePickedImage, revivePickedImage, type PickedImage } from '../components/ImageDropzone';
import { Button, Card, ErrorBanner, Spinner } from '../components/Primitives';
import { useConnection } from '../state/ConnectionContext';
import { useLatestRequest } from '../utils/useLatestRequest';
import { useStoredState } from '../utils/useStoredState';

export function SimilarityPanel() {
  const { config } = useConnection();
  const [imageA, setImageA] = useStoredState<PickedImage | null>(
    'sidecar.similarity.imageA',
    null,
    revivePickedImage,
  );
  const [imageB, setImageB] = useStoredState<PickedImage | null>(
    'sidecar.similarity.imageB',
    null,
    revivePickedImage,
  );
  const [result, setResult] = useStoredState<SimilarityResponse | null>(
    'sidecar.similarity.result',
    null,
  );
  const { busy, run: request, invalidate } = useLatestRequest();
  const [error, setError] = useState<string | null>(null);
  const [inputKey, setInputKey] = useState(0);

  const clear = () => {
    invalidate();
    releasePickedImage(imageA);
    releasePickedImage(imageB);
    setImageA(null);
    setImageB(null);
    setResult(null);
    setError(null);
    setInputKey((key) => key + 1);
  };

  const run = async () => {
    if (!imageA || !imageB) return;
    setError(null);
    await request(
      () => api.similarity(config, imageA.file, imageB.file),
      setResult,
      (err) => setError(err instanceof Error ? err.message : String(err)),
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-ink-3">
        Compares Vision feature-print embeddings — the same tech behind reverse image search
        and photo de-duplication. Lower distance = more similar.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <ImageDropzone
          key={`a-${inputKey}`}
          label="Image A"
          preview={imageA?.previewUrl ?? null}
          onPick={(picked) => { invalidate(); setImageA(picked); setResult(null); }}
        />
        <ImageDropzone
          key={`b-${inputKey}`}
          label="Image B"
          preview={imageB?.previewUrl ?? null}
          onPick={(picked) => { invalidate(); setImageB(picked); setResult(null); }}
        />
      </div>
      <div className="flex items-center gap-3">
        <Button onClick={() => void run()} disabled={!imageA || !imageB || busy}>Compare</Button>
        <Button
          variant="ghost"
          onClick={clear}
          disabled={busy || (!imageA && !imageB && !result && !error)}
        >
          Clear
        </Button>
        {busy && <Spinner />}
      </div>
      {error && <ErrorBanner message={error} />}

      {result && (
        <Card title="Result">
          <div className="flex items-baseline gap-4">
            <span className="text-4xl font-bold text-cyan-a">{result.distance.toFixed(3)}</span>
            <span className="text-sm text-ink-2">distance → “{result.similarity_hint}”</span>
          </div>
        </Card>
      )}
    </div>
  );
}
