import { useEffect, useRef, useState } from 'react';
import { MicRecorder } from '../utils/recorder';
import { useCloseWhenUnavailable } from '../utils/useCloseWhenHidden';
import { ConfirmButton } from './ConfirmButton';
import { Button } from './Primitives';

/** Recording grows ~11.5 MB of buffered audio per minute and keeps doing so
 * even while the panel is hidden, so cap it. Five minutes is far above any
 * realistic clip and still well under the server's 50 MB upload cap. */
const MAX_RECORDING_MS = 5 * 60 * 1000;

/** The localhost hint only explains a page that isn't a secure context; a
 * denied permission or a missing mic got it too. */
export function micErrorMessage(error: unknown, secureContext: boolean): string {
  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message !== 'string') return 'Microphone unavailable';
  const hint = secureContext ? '' : ' (mic capture needs https or http://localhost)';
  return `Microphone unavailable: ${message}${hint}`;
}

/** File upload + microphone recording (encoded to WAV client-side). */
export function AudioInput({ audio, onAudio }: {
  /** What the panel holds now, also when it was restored after a reload. */
  audio: Blob | null;
  onAudio: (audio: Blob, name: string) => void;
}) {
  // A chosen file is a File (IndexedDB keeps the type); a plain Blob was
  // recorded here, so the panel has the only copy.
  const hasRecording = audio !== null && !(audio instanceof File);
  const inputRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MicRecorder | null>(null);
  const autoStopRef = useRef<number | null>(null);
  const [recording, setRecording] = useState(false);
  // True while the permission prompt is up: a second click must not start a
  // second recorder and orphan the first (with its mic) behind it.
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [micError, setMicError] = useState<string | null>(null);

  // Panels remount this component (key bump) on Clear — without teardown an
  // in-progress recording would keep the mic live and buffering forever.
  useEffect(
    () => () => {
      if (autoStopRef.current !== null) clearTimeout(autoStopRef.current);
      recorderRef.current?.discard();
      recorderRef.current = null;
    },
    [],
  );

  const finishRecording = async (autoStopped: boolean) => {
    const recorder = recorderRef.current;
    if (!recorder?.isRecording) return;
    if (autoStopRef.current !== null) {
      clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
    try {
      const blob = await recorder.stop();
      setRecording(false);
      const stamp = new Date().toISOString().slice(11, 19);
      setFileName(`recording-${stamp}.wav${autoStopped ? ' (auto-stopped at 5 min)' : ''}`);
      onAudio(blob, 'recording.wav');
    } catch (error) {
      recorder.discard();
      setRecording(false);
      setMicError(error instanceof Error ? error.message : 'Recording failed');
    }
  };
  // The auto-stop timer must call the latest render's closure, not the one
  // captured five minutes ago.
  const finishRef = useRef(finishRecording);
  finishRef.current = finishRecording;

  // A greyed-out panel disables "Stop recording", so stop here instead: the
  // mic is released and the clip so far is kept, as with a manual stop. A
  // recording still waiting on the permission prompt is abandoned instead.
  useCloseWhenUnavailable(() => {
    if (startingRef.current) {
      recorderRef.current?.discard();
      recorderRef.current = null;
      return;
    }
    void finishRef.current(false);
  });

  const toggleRecording = async () => {
    if (startingRef.current) return;
    setMicError(null);
    try {
      if (!recording) {
        const recorder = new MicRecorder();
        recorderRef.current = recorder;
        startingRef.current = true;
        setStarting(true);
        try {
          await recorder.start();
        } finally {
          startingRef.current = false;
          setStarting(false);
        }
        setRecording(true);
        autoStopRef.current = window.setTimeout(() => {
          autoStopRef.current = null;
          void finishRef.current(true);
        }, MAX_RECORDING_MS);
      } else {
        await finishRecording(false);
      }
    } catch (error) {
      // Discarded during the prompt (unmount or a greyed-out panel): the mic
      // is already released, and there is nothing to report.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      recorderRef.current?.discard();
      setRecording(false);
      setMicError(
        micErrorMessage(error, window.isSecureContext),
      );
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={() => inputRef.current?.click()}>
          Choose audio file
        </Button>
        <ConfirmButton
          variant={recording ? 'danger' : 'ghost'}
          disabled={starting}
          needed={hasRecording && !recording}
          question="Replace the recording you have?"
          confirmLabel="Yes, replace"
          onConfirm={() => void toggleRecording()}
        >
          {recording ? '■ Stop recording' : '● Record microphone'}
        </ConfirmButton>
        {fileName && <span className="text-xs text-ink-3">{fileName}</span>}
      </div>
      <p className="text-xs text-ink-3">
        WAV, M4A/AAC, MP3, AIFF, CAF or FLAC. Mic recordings are encoded to WAV in the browser.
      </p>
      {micError && <p role="alert" className="text-xs text-amber-a">{micError}</p>}
      <input
        ref={inputRef}
        type="file"
        accept="audio/*,.wav,.m4a,.mp3,.aiff,.caf,.flac"
        hidden
        data-testid="audio-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Reset, so choosing the same file again still fires change.
          event.target.value = '';
          if (file) {
            setFileName(file.name);
            onAudio(file, file.name);
          }
        }}
      />
    </div>
  );
}
