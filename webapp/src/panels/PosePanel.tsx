import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { BodyPoseResponse, HandPoseResponse } from '../api/types';
import { ImageDropzone, releasePickedImage, revivePickedImage, type PickedImage } from '../components/ImageDropzone';
import { Icon } from '../components/Icon';
import { LiveCameraView } from '../components/LiveCameraView';
import { ClearButton } from '../components/ConfirmButton';
import { Button, Card, ErrorBanner, Spinner } from '../components/Primitives';
import { useConnection } from '../state/ConnectionContext';
import { drawImageWithPoints, drawPreviewUnavailable, drawSkeletons, placedJoints } from '../utils/overlay';
import { useLatestRequest } from '../utils/useLatestRequest';
import { usePersistentState } from '../utils/usePersistentState';
import { useStoredState } from '../utils/useStoredState';

type PoseResult =
  | { kind: 'body'; response: BodyPoseResponse }
  | { kind: 'hand'; response: HandPoseResponse };

export function PosePanel() {
  const { config } = useConnection();
  const [image, setImage] = useStoredState<PickedImage | null>(
    'sidecar.pose.image',
    null,
    revivePickedImage,
  );
  const [mode, setMode] = usePersistentState<'body' | 'hand'>('sidecar.pose.mode', 'body');
  const [result, setResult] = useStoredState<PoseResult | null>('sidecar.pose.result', null);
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
    element.onload = () => {
      if (result.kind === 'body') {
        drawSkeletons(canvas, element, result.response.persons);
      } else {
        drawImageWithPoints(
          canvas,
          element,
          result.response.hands.map((hand) => placedJoints(hand.joints)),
        );
      }
    };
    element.src = image.previewUrl;
    return () => {
      element.onload = null;
      element.onerror = null;
    };
  }, [result, image, live]);

  const run = async () => {
    if (!image) return;
    setError(null);
    await request<PoseResult>(
      async () =>
        mode === 'body'
          ? { kind: 'body', response: await api.bodyPose(config, image.file) }
          : { kind: 'hand', response: await api.handPose(config, image.file) },
      setResult,
      (err) => setError(err instanceof Error ? err.message : String(err)),
    );
  };

  const summary =
    result === null
      ? null
      : result.kind === 'body'
        ? `${result.response.persons.length} person(s) detected`
        : `${result.response.hands.length} hand(s): ${result.response.hands
            .map((hand) => hand.chirality ?? 'unknown')
            .join(', ') || '—'}`;

  return (
    <div className="flex flex-col gap-3">
      {live ? (
        <LiveCameraView
          mode={mode === 'body' ? 'body' : 'hands'}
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
        <select
          aria-label="Detect"
          value={mode}
          onChange={(event) => setMode(event.target.value as 'body' | 'hand')}
          className="rounded-lg border border-line bg-navy/70 px-3 py-2 text-sm"
        >
          <option value="body">Body skeleton</option>
          <option value="hand">Hand joints</option>
        </select>
        {!live && (
          <Button onClick={() => void run()} disabled={!image || busy}>Detect pose</Button>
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

      {!live && summary && (
        <Card title={summary}>
          <canvas ref={canvasRef} className="w-full rounded-lg" />
        </Card>
      )}
    </div>
  );
}
