/**
 * A panel over the current screen: settings, scripts, jump list, help. Moves
 * focus in when it opens, keeps Tab inside, closes on Escape or a tap
 * outside, and gives focus back to what opened it.
 */
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import Icon from './icons';

export interface SheetProps {
  title: string;
  onClose(): void;
  children: ReactNode;
  /** 'side' docks to the edge on wide screens; 'center' floats. */
  placement?: 'side' | 'center';
}

const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea, summary, [tabindex="0"]';

export default function Sheet({ title, onClose, children, placement = 'center' }: SheetProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const opener = document.activeElement;
    panelRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return (
    <div
      className={`sheet-backdrop sheet-${placement}`}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          // The prompter also listens for Escape; one press closes one thing.
          event.stopPropagation();
          event.nativeEvent.stopImmediatePropagation();
          onClose();
          return;
        }
        if (event.key !== 'Tab' || panelRef.current === null) return;
        const items = [...panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
          (el) => el.offsetParent !== null,
        );
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        if (event.shiftKey && (active === first || active === panelRef.current)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={panelRef}
      >
        <header className="sheet-header">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}
