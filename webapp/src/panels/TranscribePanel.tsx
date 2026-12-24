import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { TranscribeResponse } from '../api/types';
import { AudioInput } from '../components/AudioInput';
import { ClearButton } from '../components/ConfirmButton';
import { Button, Card, CopyButton, ErrorBanner, Spinner, inputClass } from '../components/Primitives';
import { useConnection } from '../state/ConnectionContext';
import { useLatestRequest } from '../utils/useLatestRequest';
import { usePersistentState } from '../utils/usePersistentState';
import { useStoredState } from '../utils/useStoredState';

export function TranscribePanel() {
  const { config, connectedConfig, status } = useConnection();
  const [audio, setAudio] = useStoredState<Blob | null>('sidecar.transcribe.audio', null);
  const [locale, setLocale] = usePersistentState('sidecar.transcribe.locale', 'en-US');
  const [installed, setInstalled] = useState<string[]>([]);
  const [result, setResult] = useStoredState<TranscribeResponse | null>(
    'sidecar.transcribe.result',
    null,
  );
  const { busy, run: request, invalidate } = useLatestRequest();
  const [error, setError] = useState<string | null>(null);
  const [inputKey, setInputKey] = useState(0);

  const clear = () => {
    invalidate();
    setAudio(null);
    setResult(null);
    setError(null);
    setInputKey((key) => key + 1);
  };

  useEffect(() => {
    if (status !== 'online' || !connectedConfig) return;
    let cancelled = false;
    api
      .transcribeLocales(connectedConfig)
      .then((locales) => {
        if (!cancelled) setInstalled(locales.installed);
      })
      .catch(() => {
        if (!cancelled) setInstalled([]);
      });
    return () => {
      cancelled = true;
    };
  }, [connectedConfig, status]);

  const run = async () => {
    if (!audio) return;
    setError(null);
    await request(
      () => api.transcribe(config, audio, locale),
      setResult,
      (err) => setError(err instanceof Error ? err.message : String(err)),
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <AudioInput key={inputKey} audio={audio} onAudio={(blob) => { invalidate(); setAudio(blob); setResult(null); }} />
      <div className="flex items-center gap-3">
        <input
          className={`${inputClass} w-28`}
          value={locale}
          onChange={(event) => setLocale(event.target.value)}
          aria-label="Locale"
        />
        <Button onClick={() => void run()} disabled={!audio || busy}>Transcribe</Button>
        <ClearButton onClear={clear} disabled={busy || (!audio && !result && !error)} />
        {busy && <Spinner label="Transcribing on-device…" />}
      </div>
      {installed.length > 0 && (
        <p className="text-xs text-ink-3">Installed models: {installed.join(', ')}</p>
      )}
      {error && <ErrorBanner message={error} />}

      {result && (
        <>
          <Card title={`Transcript (${result.locale})`} actions={<CopyButton text={result.text} />}>
            <p dir="auto" className="whitespace-pre-wrap text-sm leading-relaxed">{result.text || '(silence)'}</p>
          </Card>
          {result.segments.length > 0 && (
            <Card title="Segments">
              <ul className="flex flex-col gap-1 font-mono text-xs text-ink-2">
                {result.segments.map((segment, index) => (
                  <li key={index}>
                    <span className="text-cyan-a">
                      {segment.start_s.toFixed(1)}–{segment.end_s.toFixed(1)}s
                    </span>{' '}
                    <span dir="auto">{segment.text}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
