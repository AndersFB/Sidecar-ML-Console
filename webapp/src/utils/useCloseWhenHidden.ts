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
 * True when an observer entry that stopped intersecting means the element is
 * really hidden (its panel switched away: `hidden` gives it no box) rather
 * than merely scrolled out of view — scrolling up to the sliders must not end
 * a live stream.
 */
function isReallyHidden(entry: IntersectionObserverEntry): boolean {
  if (entry.isIntersecting) return false;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return true;
  const rect = entry.boundingClientRect;
  return !rect || (rect.width === 0 && rect.height === 0);
}

/**
 * Calls `onClose` when the observed element stops being visible: its panel
 * is hidden, not just scrolled out of view. Visited panels stay mounted while
 * hidden, so camera views need this to avoid keeping the webcam live behind
 * another panel. It also closes when the panel is greyed out (see
 * `useCloseWhenUnavailable`).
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
      if (entries.some(isReallyHidden)) onCloseRef.current();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
}
