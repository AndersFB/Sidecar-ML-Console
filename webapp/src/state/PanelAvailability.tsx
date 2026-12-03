import { createContext, useContext, type DragEvent, type ReactNode } from 'react';

/** True while the surrounding panel's capability is reported unavailable. */
const PanelUnavailableContext = createContext(false);

/**
 * Whether the panel this component sits in is greyed out because the phone
 * reports its capability unavailable. Live views use it to end their session,
 * since their Stop button is disabled along with everything else.
 */
export function usePanelUnavailable(): boolean {
  return useContext(PanelUnavailableContext);
}

function swallowDrag(event: DragEvent) {
  event.preventDefault();
  event.stopPropagation();
  // Show the "not allowed" cursor rather than a copy cursor.
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
}

/**
 * Wraps one panel. While `unavailable`, a disabled `<fieldset>` disables every
 * input, select, textarea and button inside it (the browser does this, so no
 * panel has to opt in) and the panel is dimmed. Text, links and `<details>`
 * stay usable, so the panel's own help can still be read. The reason is shown
 * by the banner above the panel, not here.
 */
export function CapabilityGate({
  unavailable,
  children,
}: {
  unavailable: boolean;
  children: ReactNode;
}) {
  return (
    <PanelUnavailableContext.Provider value={unavailable}>
      <fieldset
        disabled={unavailable}
        // Drop targets inside (the image dropzone) are disabled buttons now; a
        // file dropped on them would make the browser open it and leave the
        // console. Swallow drags in the capture phase so nothing inside sees them.
        onDragOverCapture={unavailable ? swallowDrag : undefined}
        onDropCapture={unavailable ? swallowDrag : undefined}
        data-testid="capability-gate"
        className="m-0 min-w-0 border-0 p-0 transition-opacity disabled:opacity-50"
      >
        {children}
      </fieldset>
    </PanelUnavailableContext.Provider>
  );
}
