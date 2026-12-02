import { useCallback, useEffect, useRef, useState } from 'react';
import { useConnection } from '../state/ConnectionContext';

/**
 * One request at a time per panel, and only the latest one counts.
 *
 * Panels used to apply whatever came back: pick photo B while photo A was
 * still being read and A's text, boxes or result landed on B. `run` applies
 * a result or error only if no newer `run`, `invalidate` (the panel's input
 * changed), unmount, or reconnect to another phone happened in between.
 */
export function useLatestRequest() {
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const { connectedConfig } = useConnection();

  const invalidate = useCallback(() => {
    generation.current += 1;
    setBusy(false);
  }, []);

  // Unmount, and a reconnect (possibly to another phone), drop what's in flight.
  useEffect(() => invalidate, [invalidate, connectedConfig]);

  const run = useCallback(
    async <T,>(
      work: () => Promise<T>,
      apply: (value: T) => void,
      fail: (error: unknown) => void,
    ): Promise<void> => {
      generation.current += 1;
      const mine = generation.current;
      setBusy(true);
      try {
        const value = await work();
        if (mine === generation.current) apply(value);
      } catch (error) {
        if (mine === generation.current) fail(error);
      } finally {
        if (mine === generation.current) setBusy(false);
      }
    },
    [],
  );

  return { busy, run, invalidate };
}
