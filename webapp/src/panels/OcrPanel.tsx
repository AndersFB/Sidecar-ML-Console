import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { OcrResponse } from '../api/types';
import { ImageDropzone, releasePickedImage, revivePickedImage, type PickedImage } from '../components/ImageDropzone';
import { ClearButton } from '../components/ConfirmButton';
import { Button, Card, CopyButton, ErrorBanner, Spinner } from '../components/Primitives';
import { useConnection } from '../state/ConnectionContext';
import { drawImageWithBoxes, drawPreviewUnavailable } from '../utils/overlay';
import { useLatestRequest } from '../utils/useLatestRequest';
import { useStoredState } from '../utils/useStoredState';

export function OcrPanel() {
  const { config } = useConnection();
  const [image, setImage] = useStoredState<PickedImage | null>(
    'sidecar.ocr.image',
    null,
    revivePickedImage,
  );
  const [result, setResult] = useStoredState<OcrResponse | null>('sidecar.ocr.result', null);
  const { busy, run: request, invalidate } = useLatestRequest();
  const [error, setError] = useState<string | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const clear = () => {
    invalidate();
    releasePickedImage(image);
    setImage(null);
    setResult(null);
    setError(null);
    setInputKey((key) => key + 1);
  };

  // The canvas only mounts once `result` renders, so drawing must happen here.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !result || !image) return;
    const element = new Image();
    element.onerror = () => drawPreviewUnavailable(canvas);
    element.onload = () =>
      drawImageWithBoxes(
        canvas,
        element,
        result.lines.map((line) => ({ box: line.box_px, label: line.text })),
      );
    element.src = image.previewUrl;
    return () => {
      element.onload = null;
      element.onerror = null;
    };
  }, [result, image]);

  const run = async () => {
    if (!image) return;
    setError(null);
    await request(
      () => api.ocr(config, image.file),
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
        <Button onClick={() => void run()} disabled={!image || busy}>Read text</Button>
        <ClearButton onClear={clear} disabled={busy || (!image && !result && !error)} />
        {busy && <Spinner label="Recognizing…" />}
      </div>
      {error && <ErrorBanner message={error} />}

      {result && (
        <>
          <Card title={`Detected ${result.lines.length} line(s)`}>
            <canvas ref={canvasRef} className="w-full rounded-lg" data-testid="ocr-canvas" />
          </Card>
          <Card
            title="Extracted text"
            actions={<CopyButton text={result.text} />}
          >
            <pre className="whitespace-pre-wrap font-mono text-sm text-ink" data-testid="ocr-text">
              {result.text || '(no text found)'}
            </pre>
          </Card>
        </>
      )}
    </div>
  );
}
