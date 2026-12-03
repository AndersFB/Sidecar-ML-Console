import { useEffect, useRef } from 'react';
import { usePanelUnavailable } from '../state/PanelAvailability';

/**
 * Calls `onClose` when the surrounding panel is greyed out (capability
 * unavailable after a reconnect): the Stop button is disabled then, so a
 * running session must not keep going.
 */
export function useCloseWhenUnavailable(onClose: () => void): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const unavailable = usePanelUnavailable();

  useEffect(() => {
    if (unavailable) onCloseRef.current();
  }, [unavailable]);
}

/**
 * Calls `onClose` when the observed element stops being visible. Visited
 * panels stay mounted while hidden, so camera views need this to avoid
 * keeping the webcam live behind another panel. It also closes when the
 * panel is greyed out (see `useCloseWhenUnavailable`).
 */
export function useCloseWhenHidden(
  ref: React.RefObject<HTMLElement | null>,
  onClose: () => void,
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useCloseWhenUnavailable(onClose);

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => !entry.isIntersecting)) onCloseRef.current();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
}
