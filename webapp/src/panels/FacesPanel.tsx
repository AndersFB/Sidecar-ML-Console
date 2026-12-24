import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { FacesResponse } from '../api/types';
import { ImageDropzone, releasePickedImage, revivePickedImage, type PickedImage } from '../components/ImageDropzone';
import { Icon } from '../components/Icon';
import { LiveCameraView } from '../components/LiveCameraView';
import { ClearButton } from '../components/ConfirmButton';
import { Button, Card, ErrorBanner, Spinner } from '../components/Primitives';
import { useConnection } from '../state/ConnectionContext';
import { drawImageWithPoints, drawPreviewUnavailable } from '../utils/overlay';
import { useLatestRequest } from '../utils/useLatestRequest';
import { useStoredState } from '../utils/useStoredState';

export function FacesPanel() {
  const { config } = useConnection();
  const [image, setImage] = useStoredState<PickedImage | null>(
    'sidecar.faces.image',
    null,
    revivePickedImage,
  );
  const [result, setResult] = useStoredState<FacesResponse | null>('sidecar.faces.result', null);
  const { busy, run: request, invalidate } = useLatestRequest();
  const [live, setLive] = useState(false);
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

  const toggleLive = () => {
    setError(null);
    setLive((value) => !value);
  };

  // The canvas only mounts once `result` renders, so drawing must happen here.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !result || !image) return;
    const element = new Image();
    element.onerror = () => drawPreviewUnavailable(canvas);
    element.onload = () =>
      drawImageWithPoints(
        canvas,
        element,
        result.faces.flatMap((face) => Object.values(face.landmarks)),
      );
    element.src = image.previewUrl;
    return () => {
      element.onload = null;
      element.onerror = null;
    };
  }, [result, image, live]);

  const run = async () => {
    if (!image) return;
    setError(null);
    await request(
      () => api.faces(config, image.file),
      setResult,
      (err) => setError(err instanceof Error ? err.message : String(err)),
    );
  };

  return (
    <div className="flex flex-col gap-3">
      {live ? (
        <LiveCameraView
          mode="faces"
          onClose={() => setLive(false)}
          onError={(message) => {
            setError(message);
            setLive(false);
          }}
        />
      ) : (
        <ImageDropzone
          key={inputKey}
          preview={image?.previewUrl ?? null}
          onPick={(picked) => { invalidate(); setImage(picked); setResult(null); }}
        />
      )}
      <div className="flex items-center gap-3">
        {!live && (
          <Button onClick={() => void run()} disabled={!image || busy}>Detect faces</Button>
        )}
        <Button variant={live ? 'danger' : 'ghost'} onClick={toggleLive} disabled={busy}>
          {live ? (
            '■ Stop live camera'
          ) : (
            <span className="flex items-center gap-1.5">
              <Icon name="video" size={15} /> Live camera
            </span>
          )}
        </Button>
        {!live && (
          <ClearButton onClear={clear} disabled={busy || (!image && !result && !error)} />
        )}
        {busy && <Spinner />}
      </div>
      {error && <ErrorBanner message={error} />}

      {!live && result && (
        <Card title={`${result.faces.length} face(s)`}>
          <canvas ref={canvasRef} className="w-full rounded-lg" data-testid="faces-canvas" />
          <ul className="mt-2 flex flex-col gap-1 text-xs text-ink-2">
            {result.faces.map((face, index) => (
              <li key={index} className="font-mono">
                #{index + 1} roll {face.roll_deg ?? '–'}° · yaw {face.yaw_deg ?? '–'}° · pitch{' '}
                {face.pitch_deg ?? '–'}°
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
