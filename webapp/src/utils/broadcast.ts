import { useLayoutEffect, type RefObject } from 'react';

/** Shown when the phone answers a broadcast with an error (403, 409) or drops it. */
export const BROADCAST_REFUSED_MESSAGE =
  'The phone refused the broadcast — check that Allow broadcasts is on and no other broadcast is running.';

/**
 * Ends a broadcast `<img>`/`<audio>`'s request. The phone serves one broadcast
 * at a time, and a detached element can keep its connection (and the slot)
 * open, so the src is removed — plus `load()` for media, which is what makes
 * an `<audio>` actually drop its connection.
 */
export function releaseMediaSource(element: HTMLImageElement | HTMLMediaElement | null): void {
  if (!element) return;
  element.removeAttribute('src');
  if (element instanceof HTMLMediaElement) {
    try {
      element.load();
    } catch {
      // jsdom and some engines don't implement load(); the src is already gone
    }
  }
}

/**
 * Releases a broadcast element's source on a real unmount (or before its src
 * changes), and makes sure the element carries `src` while mounted. Effect
 * based rather than a callback ref: under <StrictMode> React runs setup →
 * cleanup → setup on mount and does not re-apply an unchanged src attribute,
 * so the setup here puts it back after the simulated cleanup removed it.
 */
export function useReleaseOnUnmount(
  ref: RefObject<HTMLImageElement | HTMLMediaElement | null>,
  src: string | null,
): void {
  // A layout effect: its cleanup runs in the same commit that swaps in a new
  // element (key={src}), so the old connection is dropped right away rather
  // than after paint, while the new one is already asking for the one slot.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !src) return undefined;
    if (element.getAttribute('src') !== src) element.setAttribute('src', src);
    return () => releaseMediaSource(element);
  }, [ref, src]);
}
