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
  // '' is Auto-detect: the request then carries no `source` and the phone
  // detects the language itself.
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

  // A saved language this phone doesn't offer would leave the select showing
  // its first option while the request (and the card title) used the stale
  // value — swap it for a default the list does have.
  useEffect(() => {
    if (languages.length === 0) return;
    const sourceStale = source !== '' && !languages.includes(source);
    const targetStale = !languages.includes(target);
    if (!sourceStale && !targetStale) return;
    // A stale source becomes Auto-detect; a stale target the first offered
    // language that differs from the source, so Translate isn't disabled.
    const nextSource = sourceStale ? '' : source;
    const nextTarget = targetStale
      ? (languages.find((language) => language !== nextSource) ?? languages[0])
      : target;
    changePair(() => {
      if (sourceStale) setSource(nextSource);
      if (targetStale) setTarget(nextTarget);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [languages, source, target]);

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
      () => api.translate(config, [text.trim()], source || undefined, target),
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

  // Before the phone's list arrives, keep the saved choices selectable too.
  const options =
    languages.length > 0
      ? languages
      : [...new Set(['en', 'de', 'fr', 'es', 'da', target, ...(source ? [source] : [])])];
  const samePair = source !== '' && source === target;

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
          <option value="">Auto-detect</option>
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
        <Button onClick={() => void run()} disabled={busy || !text.trim() || samePair}>Translate</Button>
        <Button
          variant="ghost"
          onClick={clear}
          disabled={busy || (!text && result === null && !error)}
        >
          Clear
        </Button>
        {busy && <Spinner />}
      </div>
      {samePair && (
        <p className="text-xs text-ink-3">Pick two different languages to translate.</p>
      )}
      <p className="text-xs text-ink-3">
        Language pairs must be downloaded on the iPhone first (Sidecar ML app → Settings →
        Translation).
      </p>
      {error && <ErrorBanner message={error} />}

      {result !== null && (
        <Card title={`Translation (${target})`} actions={<CopyButton text={result} />}>
          <p dir="auto" className="whitespace-pre-wrap text-sm leading-relaxed">{result}</p>
        </Card>
      )}
    </div>
  );
}
