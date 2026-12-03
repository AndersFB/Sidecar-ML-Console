import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useRef, type ReactNode } from 'react';
import { VoiceBroadcastView } from '../components/LiveVoiceView';
import { FaceBroadcastView } from '../components/LiveFaceView';
import { ConnectionProvider } from '../state/ConnectionContext';
import { CapabilityGate } from '../state/PanelAvailability';
import { useCloseWhenHidden } from '../utils/useCloseWhenHidden';
import { BASE } from './msw/handlers';

function LiveThing({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useCloseWhenHidden(ref, onClose);
  return <div ref={ref}>live</div>;
}

describe('CapabilityGate', () => {
  it('ends a live session when its panel is greyed out, since Stop is disabled', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <CapabilityGate unavailable={false}>
        <LiveThing onClose={onClose} />
      </CapabilityGate>,
    );
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <CapabilityGate unavailable>
        <LiveThing onClose={onClose} />
      </CapabilityGate>,
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe('visibility', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    function stubObserverReporting(entry: Partial<IntersectionObserverEntry>) {
      class Reporting {
        constructor(private callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          this.callback(
            [{ target, isIntersecting: false, ...entry } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
        }
        disconnect() {}
        unobserve() {}
        takeRecords() {
          return [];
        }
      }
      vi.stubGlobal('IntersectionObserver', Reporting);
    }

    it('keeps a live session running when it is only scrolled out of view', () => {
      // Scrolling up to the sliders used to stop the stream.
      stubObserverReporting({ boundingClientRect: { width: 640, height: 480 } as DOMRectReadOnly });
      const onClose = vi.fn();
      render(<LiveThing onClose={onClose} />);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('ends a live session when its panel is hidden (no box)', () => {
      stubObserverReporting({ boundingClientRect: { width: 0, height: 0 } as DOMRectReadOnly });
      const onClose = vi.fn();
      render(<LiveThing onClose={onClose} />);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('broadcast views', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    // An observer that reports every element as scrolled out of view at once.
    function stubNotIntersecting() {
      class NotIntersecting {
        constructor(private callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          this.callback(
            [{ target, isIntersecting: false } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
        }
        disconnect() {}
        unobserve() {}
        takeRecords() {
          return [];
        }
      }
      vi.stubGlobal('IntersectionObserver', NotIntersecting);
    }

    const cases: [string, (onClose: () => void) => ReactNode, string][] = [
      ['voice', (onClose) => <VoiceBroadcastView onError={() => {}} onClose={onClose} />, 'voice-broadcast'],
      ['face', (onClose) => <FaceBroadcastView onError={() => {}} onClose={onClose} />, 'face-broadcast'],
    ];

    it.each(cases)(
      '%s broadcast keeps playing when scrolled out of view, but closes when unavailable',
      (_name, view, testId) => {
        localStorage.clear();
        localStorage.setItem('sidecar.baseUrl', BASE);
        stubNotIntersecting();
        const onClose = vi.fn();
        const tree = (unavailable: boolean) => (
          <ConnectionProvider>
            <CapabilityGate unavailable={unavailable}>{view(onClose)}</CapabilityGate>
          </ConnectionProvider>
        );

        const { rerender } = render(tree(false));
        expect(screen.getByTestId(testId)).toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();

        rerender(tree(true));
        expect(onClose).toHaveBeenCalledTimes(1);
      },
    );
  });
});
