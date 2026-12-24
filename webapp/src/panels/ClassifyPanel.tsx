import { useState } from 'react';
import { api } from '../api/client';
import type { ClassifyResponse } from '../api/types';
import { ImageDropzone, releasePickedImage, revivePickedImage, type PickedImage } from '../components/ImageDropzone';
import { ClearButton } from '../components/ConfirmButton';
import { Button, Card, ErrorBanner, Spinner } from '../components/Primitives';
import { useConnection } from '../state/ConnectionContext';
import { useLatestRequest } from '../utils/useLatestRequest';
import { useStoredState } from '../utils/useStoredState';

export function ClassifyPanel() {
  const { config } = useConnection();
  const [image, setImage] = useStoredState<PickedImage | null>(
    'sidecar.classify.image',
    null,
    revivePickedImage,
  );
  const [result, setResult] = useStoredState<ClassifyResponse | null>('sidecar.classify.result', null);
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
      () => api.classify(config, image.file, 12),
      setResult,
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
        <Button onClick={() => void run()} disabled={!image || busy}>Classify</Button>
        <ClearButton onClear={clear} disabled={busy || (!image && !result && !error)} />
        {busy && <Spinner />}
      </div>
      {error && <ErrorBanner message={error} />}

      {result && (
        <Card title="Labels">
          {result.classifications.length === 0 && (
            <p className="text-sm text-ink-3">Nothing confidently recognized.</p>
          )}
          <ul className="flex flex-col gap-1.5">
            {result.classifications.map((item) => (
              <li key={item.label} className="flex items-center gap-3 text-sm">
                <span className="w-40 truncate">{item.label}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-navy">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-indigo-a to-cyan-a"
                    style={{ width: `${Math.round(item.confidence * 100)}%` }}
                  />
                </div>
                <span className="w-12 text-right font-mono text-xs text-ink-2">
                  {(item.confidence * 100).toFixed(1)}%
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
