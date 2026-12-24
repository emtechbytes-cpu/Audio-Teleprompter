/**
 * The current line, as large as its space allows. It is read from two metres
 * away, so instead of a few fixed sizes the type is fitted to the box, and
 * the line is never cut off.
 */
import { useCallback, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';

const MIN_PX = 14;
const MAX_PX = 136;

export default function FitLine({ fitKey, children }: { fitKey: string; children: ReactNode }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLParagraphElement | null>(null);

  const fit = useCallback((): void => {
    const box = boxRef.current;
    const text = textRef.current;
    if (box === null || text === null) return;
    let low = MIN_PX;
    let high = Math.max(MIN_PX, Math.min(MAX_PX, Math.floor(box.clientWidth * 0.15)));
    while (low < high) {
      const size = Math.ceil((low + high) / 2);
      text.style.fontSize = `${size}px`;
      const fits =
        text.offsetHeight <= box.clientHeight && text.scrollWidth <= box.clientWidth;
      if (fits) low = size;
      else high = size - 1;
    }
    text.style.fontSize = `${low}px`;
  }, []);

  useLayoutEffect(fit, [fit, fitKey]);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box === null) return;
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    // The first fit can run before the bundled font is ready.
    void document.fonts?.ready.then(fit);
    return () => observer.disconnect();
  }, [fit]);

  return (
    <div className="fit-box" ref={boxRef}>
      <p className="line-current" ref={textRef}>
        {children}
      </p>
    </div>
  );
}
