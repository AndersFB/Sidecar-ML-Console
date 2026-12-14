import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

/**
 * Streaming updates state once per SSE token, and every write re-serializes
 * the whole value — so writes are batched to at most one per interval and
 * flushed on pagehide/hidden/unmount, which keeps reload-survival intact.
 */
const WRITE_DELAY_MS = 250;

/**
 * Without a caller's guard, a stored value must at least be the same kind as
 * the default (a list for a list, a string for a string), so a hand-edited or
 * stale entry can't reach code that calls `.map` on it.
 */
function sameKind(value: unknown, initial: unknown): boolean {
  if (initial === null || initial === undefined) return true;
  if (Array.isArray(initial)) return Array.isArray(value);
  if (typeof value !== typeof initial) return false;
  return typeof initial !== 'object' || (value !== null && !Array.isArray(value));
}

/** Guard for a stored value that must be one of a fixed set (a select's options). */
export function isOneOf<T extends string | number>(values: readonly T[]) {
  return (value: unknown): value is T => values.includes(value as T);
}

/**
 * Guard for a stored number that must lie in [min, max] — the range the control
 * offers and the phone accepts. Stale or hand-edited values (a count of 7, a
 * rate of 5) were sent as they were and answered 400 while the control showed
 * a valid value.
 */
export function isNumberIn(min: number, max: number) {
  return (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

/**
 * Guard for a stored object that must have every field of `template`, each of
 * the same type (numbers finite). A saved effect object from an older version
 * (no `throat`) or a hand-edited one (`"rate": "fast"`) passed the plain
 * same-kind check, and the panel's `value.toFixed` threw on every render —
 * the console stayed broken across reloads until "Reset saved data".
 */
export function hasFieldsOf<T extends object>(template: T) {
  return (value: unknown): value is T => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return Object.entries(template).every(([key, expected]) => {
      const actual = record[key];
      if (typeof actual !== typeof expected) return false;
      return typeof actual !== 'number' || Number.isFinite(actual);
    });
  };
}

/**
 * Drop-in useState that survives reloads: the initial value comes from
 * localStorage (JSON-encoded under `key`) and changes are written back,
 * batched. Falls back to `initial` on missing/corrupt entries, on a stored
 * value that fails `isValid` (default: same kind as `initial`), or on
 * unavailable storage.
 */
export function usePersistentState<T>(
  key: string,
  initial: T,
  isValid?: (value: unknown) => value is T,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key);
      if (stored !== null) {
        const parsed: unknown = JSON.parse(stored);
        if (isValid ? isValid(parsed) : sameKind(parsed, initial)) return parsed as T;
      }
    } catch {
      // corrupt entry or storage unavailable — use the default
    }
    return initial;
  });

  const pendingRef = useRef<{ key: string; value: T } | null>(null);
  const timerRef = useRef<number | null>(null);
  const flushRef = useRef(() => {});
  flushRef.current = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    try {
      localStorage.setItem(pending.key, JSON.stringify(pending.value));
    } catch {
      // storage full/unavailable — state still works, it just won't persist
    }
  };

  useEffect(() => {
    pendingRef.current = { key, value };
    if (timerRef.current === null) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        flushRef.current();
      }, WRITE_DELAY_MS);
    }
  }, [key, value]);

  useEffect(() => {
    const flush = () => flushRef.current();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      flush();
    };
  }, []);

  return [value, setValue];
}
