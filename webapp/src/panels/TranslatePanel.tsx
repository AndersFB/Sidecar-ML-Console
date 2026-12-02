import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { Button, Card, CopyButton, ErrorBanner, Spinner, inputClass } from '../components/Primitives';
import { useConnection } from '../state/ConnectionContext';
import { useLatestRequest } from '../utils/useLatestRequest';
import { usePersistentState } from '../utils/usePersistentState';
import { useStoredState } from '../utils/useStoredState';

export function TranslatePanel() {
  const { config, connectedConfig, status } = useConnection();
  const [text, setText] = usePersistentState('sidecar.translate.text', '');
  const [languages, setLanguages] = useState<string[]>([]);
  const [source, setSource] = usePersistentState('sidecar.translate.source', 'en');
  const [target, setTarget] = usePersistentState('sidecar.translate.target', 'de');
  const [result, setResult] = useStoredState<string | null>('sidecar.translate.result', null);
  const { busy, run: request, invalidate } = useLatestRequest();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (status !== 'online' || !connectedConfig) return;
    let cancelled = false;
    api
      .translationLanguages(connectedConfig)
      .then((response) => {
        if (!cancelled) setLanguages(response.languages);
      })
      .catch(() => {
        if (!cancelled) setLanguages([]);
      });
    return () => {
      cancelled = true;
    };
  }, [connectedConfig, status]);

  const clear = () => {
    invalidate();
    setText('');
    setResult(null);
    setError(null);
  };

  const run = async () => {
    if (!text.trim()) return;
    setError(null);
    setResult(null);
    await request(
      () => api.translate(config, [text], source || undefined, target),
      (response) => setResult(response.translations[0]?.text ?? ''),
      (err) => setError(err instanceof Error ? err.message : String(err)),
    );
  };

  // The card is titled with the target language, so a result for another
  // language pair would be mislabelled: drop it (and anything in flight).
  const changePair = (update: () => void) => {
    invalidate();
    update();
    setResult(null);
  };

  const options = languages.length > 0 ? languages : ['en', 'de', 'fr', 'es', 'da'];

  return (
    <div className="flex flex-col gap-3">
      <textarea
        className={`${inputClass} w-full`}
        rows={4}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="Text to translate…"
        aria-label="Text to translate"
      />
      <div className="flex items-center gap-2">
        <select
          value={source}
          onChange={(event) => { const value = event.target.value; changePair(() => setSource(value)); }}
          className="rounded-lg border border-line bg-navy/70 px-3 py-2 text-sm"
          aria-label="Source language"
        >
          {options.map((language) => (
            <option key={language} value={language}>{language}</option>
          ))}
        </select>
        <span className="text-ink-3">→</span>
        <select
          value={target}
          onChange={(event) => { const value = event.target.value; changePair(() => setTarget(value)); }}
          className="rounded-lg border border-line bg-navy/70 px-3 py-2 text-sm"
          aria-label="Target language"
        >
          {options.map((language) => (
            <option key={language} value={language}>{language}</option>
          ))}
        </select>
        <Button onClick={() => void run()} disabled={busy || !text.trim()}>Translate</Button>
        <Button
          variant="ghost"
          onClick={clear}
          disabled={busy || (!text && result === null && !error)}
        >
          Clear
        </Button>
        {busy && <Spinner />}
      </div>
      <p className="text-xs text-ink-3">
        Language pairs must be downloaded on the iPhone first (Sidecar ML app → Settings →
        Translation).
      </p>
      {error && <ErrorBanner message={error} />}

      {result !== null && (
        <Card title={`Translation (${target})`} actions={<CopyButton text={result} />}>
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{result}</p>
        </Card>
      )}
    </div>
  );
}
