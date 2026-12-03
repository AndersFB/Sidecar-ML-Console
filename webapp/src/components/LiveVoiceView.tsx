import { useEffect, useRef, useState } from 'react';
import { BROADCAST_REFUSED_MESSAGE, useReleaseOnUnmount } from '../utils/broadcast';
import {
  INVALID_ADDRESS_MESSAGE,
  LiveSocket,
  liveSocketUrl,
  streamUrl,
  voiceParametersMessage,
} from '../api/liveStream';
import type { VoiceParameters } from '../api/types';
import { useConnection } from '../state/ConnectionContext';
import { floatToPcm16, pcm16ToFloat, PcmPlayer } from '../utils/pcm';
import { MicStreamer } from '../utils/recorder';
import { useCloseWhenHidden, useCloseWhenUnavailable } from '../utils/useCloseWhenHidden';

/**
 * Streams the microphone to `GET /v1/voice/stream` and plays the transformed
 * audio back as it returns.
 *
 * Unlike the live camera — which posts one-shot frames and keeps a single
 * request in flight — this is a persistent WebSocket, so the effect retunes
 * mid-stream: changing a slider sends a control frame and the very next chunk
 * comes back with the new settings, with no gap in the audio.
 */
export function LiveVoiceView({
  parameters,
  onError,
  onClose,
}: {
  parameters: VoiceParameters;
  onError: (message: string) => void;
  onClose: () => void;
}) {
  // The connected snapshot, not the address field: `config` changes on every
  // keystroke, which restarted the mic / camera and the stream each time.
  const { connectedConfig, config: typedConfig } = useConnection();
  const config = connectedConfig ?? typedConfig;
  const containerRef = useRef<HTMLDivElement>(null);
  const socketRef = useRef<LiveSocket | null>(null);
  const playerRef = useRef<PcmPlayer | null>(null);
  const micRef = useRef<MicStreamer | null>(null);
  const readyRef = useRef(false);
  const monitorRef = useRef(true);

  const [ready, setReady] = useState(false);
  const [monitor, setMonitor] = useState(true);
  const [sent, setSent] = useState(0);
  const [received, setReceived] = useState(0);
  // The phone's latest non-fatal error frame (e.g. a rejected parameter).
  const [notice, setNotice] = useState<string | null>(null);

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useCloseWhenHidden(containerRef, onClose);

  // Mute has to reach the socket callback without restarting the stream.
  useEffect(() => {
    monitorRef.current = monitor;
    if (!monitor) playerRef.current?.stop();
  }, [monitor]);

  // One effect owns the whole session: mic → socket → speaker. It deliberately
  // does not depend on `parameters` — retuning is a control frame, not a
  // reconnect (see the separate effect below).
  useEffect(() => {
    let disposed = false;
    setNotice(null);
    const socketUrl = liveSocketUrl(config, '/v1/voice/stream');
    if (socketUrl === null) {
      onErrorRef.current(INVALID_ADDRESS_MESSAGE);
      return;
    }

    void (async () => {
      const mic = new MicStreamer((samples) => {
        if (!readyRef.current) return; // Slot not claimed yet; drop.
        socketRef.current?.sendMedia(floatToPcm16(samples));
        setSent((count) => count + 1);
      });

      try {
        await mic.start();
      } catch (error) {
        if (disposed) return;
        onErrorRef.current(
          error instanceof Error
            ? `Microphone unavailable: ${error.message} (mic capture needs http://localhost)`
            : 'Microphone unavailable',
        );
        return;
      }
      if (disposed) {
        mic.stop();
        return;
      }
      micRef.current = mic;

      const sampleRate = mic.sampleRate;
      const player = new PcmPlayer(sampleRate);
      playerRef.current = player;

      let errored = false;
      let lastServerError: string | null = null;
      socketRef.current = new LiveSocket(socketUrl, {
        onReady: () => {
          // The rate must be agreed before the first audio frame — a socket
          // handler never sees the HTTP request, so it cannot be a query
          // parameter. Without this the phone assumes 44100 and every voice
          // comes back at the wrong pitch.
          socketRef.current?.send({ type: 'format', sample_rate: sampleRate });
          socketRef.current?.send(voiceParametersMessage(parameters));
          readyRef.current = true;
          setReady(true);
        },
        onMedia: (data) => {
          lastServerError = null;
          setNotice(null);
          setReceived((count) => count + 1);
          if (monitorRef.current) player.push(pcm16ToFloat(data));
        },
        onError: (message) => {
          errored = true;
          onErrorRef.current(message);
        },
        // Not fatal: the phone keeps the stream open after reporting a bad
        // control frame, so show it and keep running. If the phone does end
        // the session, the close below reports this message as the reason.
        onServerError: (message) => {
          lastServerError = message;
          setNotice(message);
        },
        onClose: () => {
          readyRef.current = false;
          setReady(false);
          // Closed by the phone or the network: without this the view sat on
          // "Connecting…" forever with the mic still on.
          if (!errored && !disposed) {
            onErrorRef.current(lastServerError ?? 'Connection to the phone was lost.');
          }
        },
      });
    })();

    return () => {
      disposed = true;
      readyRef.current = false;
      micRef.current?.stop();
      micRef.current = null;
      socketRef.current?.close();
      socketRef.current = null;
      playerRef.current?.stop();
      playerRef.current = null;
    };
  }, [config]);

  // Retune in place. This is the whole point of a socket over a POST.
  useEffect(() => {
    if (ready) socketRef.current?.send(voiceParametersMessage(parameters));
  }, [parameters, ready]);

  return (
    <div ref={containerRef} className="flex flex-col gap-2">
      <div className="rounded-xl border border-amber-a/30 bg-amber-a/10 px-4 py-3 text-sm text-amber-a">
        <strong>Use headphones.</strong> Monitoring through speakers feeds the
        transformed voice straight back into the microphone and howls.
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-navy/60 px-4 py-3">
        <span
          data-testid="live-voice-status"
          className="font-mono text-xs text-cyan-a"
        >
          {ready ? `● live · ${sent} sent · ${received} back` : 'Connecting to the phone…'}
        </span>
        <label className="flex items-center gap-1.5 text-xs text-ink-2">
          <input
            type="checkbox"
            checked={monitor}
            onChange={(event) => setMonitor(event.target.checked)}
            className="accent-cyan-a"
          />
          Monitor
        </label>
      </div>
      {notice && (
        <p role="status" data-testid="live-voice-notice" className="text-xs text-amber-a">
          {notice}
        </p>
      )}
      <p className="text-xs text-ink-3">
        Audio streams to the phone in 100 ms chunks and is transformed on-device;
        nothing is recorded. Moving a slider retunes the effect without
        interrupting the stream. Only one voice stream runs at a time.
      </p>
    </div>
  );
}

/**
 * The opposite direction: the phone's *own* microphone, already transformed,
 * as a streaming WAV. Plays in a bare `<audio>` — no client library involved.
 */
export function VoiceBroadcastView({
  preset,
  onError,
  onClose,
}: {
  preset?: string;
  /** Called when the phone refuses or drops the broadcast; the parent stops the view. */
  onError: (message: string) => void;
  /** Called when the panel is greyed out (capability unavailable). */
  onClose: () => void;
}) {
  // The connected snapshot, not the address field: `config` changes on every
  // keystroke, which restarted the mic / camera and the stream each time.
  const { connectedConfig, config: typedConfig } = useConnection();
  const config = connectedConfig ?? typedConfig;
  const src = streamUrl(config, '/v1/voice/broadcast', { preset });
  // Unavailable only, not hidden: the visibility observer also fires on
  // scroll-out, which would cut a broadcast the user is still listening to.
  useCloseWhenUnavailable(onClose);
  // The phone has one broadcast slot; an element that keeps its src keeps it.
  const mediaRef = useRef<HTMLAudioElement>(null);
  useReleaseOnUnmount(mediaRef, src);
  return (
    <div className="flex flex-col gap-2">
      {src && (
        <audio
          ref={mediaRef}
          src={src}
          controls
          autoPlay
          className="w-full"
          data-testid="voice-broadcast"
          onError={() => onError(BROADCAST_REFUSED_MESSAGE)}
        />
      )}
      <p className="text-xs text-ink-3">
        The phone's own microphone, transformed on-device and streamed as WAV.
        Nothing plays? Broadcasts are off by default: turn on Settings → Allow
        broadcasts in the app (it answers 403 until then).
      </p>
    </div>
  );
}
