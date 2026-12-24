import { useEffect, useState } from 'react';
import { api, audioEnvelopeToBlob } from '../api/client';
import type { Voice } from '../api/types';
import { ClearButton } from '../components/ConfirmButton';
import { Button, Card, ErrorBanner, Spinner, inputClass } from '../components/Primitives';
import { useConnection } from '../state/ConnectionContext';
import { useLatestRequest } from '../utils/useLatestRequest';
import { isNumberIn, usePersistentState } from '../utils/usePersistentState';
import { useStoredMediaUrl } from '../utils/useStoredMedia';
import { useStoredState } from '../utils/useStoredState';

export function SpeakPanel() {
  const { config, connectedConfig, status } = useConnection();
  const [text, setText] = usePersistentState(
    'sidecar.speak.text',
    'Hello! I am your iPhone, speaking over the local network.',
  );
  const [voices, setVoices] = useState<Voice[]>([]);
  const [voice, setVoice] = usePersistentState('sidecar.speak.voice', '');
  const [rate, setRate] = usePersistentState('sidecar.speak.rate', 0.5, isNumberIn(0.2, 0.8));
  const [audioUrl, setAudio] = useStoredMediaUrl('sidecar.speak.audio');
  const [duration, setDuration] = useStoredState<number | null>('sidecar.speak.duration', null);
  const { busy, run: request, invalidate } = useLatestRequest();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (status !== 'online' || !connectedConfig) return;
    let cancelled = false;
    api
      .voices(connectedConfig)
      .then((result) => {
        if (cancelled) return;
        setVoices(result.voices);
        // A restored voice may no longer exist on the phone — fall back to default.
        setVoice((current) =>
          current && !result.voices.some((item) => item.identifier === current) ? '' : current,
        );
      })
      .catch(() => {
        if (!cancelled) setVoices([]);
      });
    return () => {
      cancelled = true;
    };
  }, [connectedConfig, status, setVoice]);

  const clear = () => {
    invalidate();
    setText('');
    setAudio(null);
    setDuration(null);
    setError(null);
  };

  const run = async () => {
    if (!text.trim()) return;
    setError(null);
    await request(
      // Only a voice the list shows: a saved one is checked when the list
      // loads, so before that (or if it failed) the menu says "Default voice"
      // while the saved id was still sent — a 400 for a voice now gone.
      () => api.speak(config, text.trim(), voices.some((item) => item.identifier === voice) ? voice : undefined, rate),
      (envelope) => {
        setAudio(audioEnvelopeToBlob(envelope));
        setDuration(envelope.duration_s);
      },
      (err) => setError(err instanceof Error ? err.message : String(err)),
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <textarea
        className={`${inputClass} w-full`}
        rows={4}
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-label="Text to speak"
      />
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={voice}
          onChange={(event) => setVoice(event.target.value)}
          className="max-w-64 rounded-lg border border-line bg-navy/70 px-3 py-2 text-sm"
          aria-label="Voice"
        >
          <option value="">Default voice (en-US)</option>
          {voices.map((item) => (
            <option key={item.identifier} value={item.identifier}>
              {item.name} · {item.language} ({item.quality}
              {item.is_personal ? ', personal' : ''})
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-xs text-ink-2">
          Rate
          <input
            type="range"
            min={0.2}
            max={0.8}
            step={0.05}
            value={rate}
            onChange={(event) => setRate(Number(event.target.value))}
          />
        </label>
        <Button onClick={() => void run()} disabled={busy || !text.trim()}>Synthesize</Button>
        <ClearButton onClear={clear} disabled={busy || (!text && !audioUrl && !error)} />
        {busy && <Spinner />}
      </div>
      {error && <ErrorBanner message={error} />}

      {audioUrl && (
        <Card title={duration ? `Generated ${duration.toFixed(1)}s of audio` : 'Audio'}>
          <audio controls src={audioUrl} className="w-full" />
          <a href={audioUrl} download="speech.wav" className="mt-2 inline-block text-xs text-cyan-a">
            Download WAV
          </a>
        </Card>
      )}
    </div>
  );
}
