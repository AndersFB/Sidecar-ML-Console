import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './Primitives';

/**
 * A button for something that can't be undone: the first click swaps it for a
 * question with Yes and Cancel. Inline rather than `window.confirm`, which
 * freezes the page and with it a streaming reply or a live effect.
 * Every destructive action in the console goes through this (owner, 2026-12-24).
 */
export function ConfirmButton({
  children,
  question,
  confirmLabel,
  onConfirm,
  disabled = false,
  needed = true,
  variant = 'ghost',
}: {
  children: ReactNode;
  question: string;
  confirmLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
  /** False when there is nothing to lose: then the first click acts. */
  needed?: boolean;
  variant?: 'ghost' | 'danger' | 'link';
}) {
  const [asking, setAsking] = useState(false);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const returnFocusRef = useRef(false);

  // A question left open must not come back after a run, or once what it was
  // about is gone.
  const open = asking && !disabled && needed;
  useEffect(() => {
    if (asking && !open) setAsking(false);
  }, [asking, open]);

  // An answer removes the focused button; give the keyboard its place back,
  // once the trigger can take it, unless the focus has moved on by then.
  useEffect(() => {
    if (open || disabled || !returnFocusRef.current) return;
    returnFocusRef.current = false;
    if (document.activeElement === document.body) {
      triggerRef.current?.querySelector('button')?.focus();
    }
  }, [open, disabled]);

  const close = () => {
    returnFocusRef.current = true;
    setAsking(false);
  };

  if (open) {
    return (
      <span
        role="group"
        aria-label={question}
        className="inline-flex flex-wrap items-center gap-2"
        onKeyDown={(event) => {
          if (event.key === 'Escape') close();
        }}
      >
        <span className="text-sm text-ink-2">{question}</span>
        <Button
          variant="danger"
          onClick={() => {
            close();
            onConfirm();
          }}
        >
          {confirmLabel}
        </Button>
        {/* Focused, so a double click or Enter can't confirm by accident. */}
        <Button variant="ghost" onClick={close} autoFocus>Cancel</Button>
      </span>
    );
  }

  const click = () => (needed ? setAsking(true) : onConfirm());
  return (
    <span ref={triggerRef} className="contents">
      {variant === 'link' ? (
        <button type="button" className="hover:text-coral" onClick={click} disabled={disabled}>
          {children}
        </button>
      ) : (
        <Button variant={variant} onClick={click} disabled={disabled}>{children}</Button>
      )}
    </span>
  );
}

/** The Clear button of a panel: drops its input and its result. */
export function ClearButton({ onClear, disabled }: { onClear: () => void; disabled?: boolean }) {
  return (
    <ConfirmButton
      question="Clear this panel?"
      confirmLabel="Yes, clear"
      onConfirm={onClear}
      disabled={disabled}
    >
      Clear
    </ConfirmButton>
  );
}
