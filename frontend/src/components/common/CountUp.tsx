import { useEffect, useRef, useState } from 'react';

const canAnimate = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const format = (v: string | number) => (typeof v === 'number' ? v.toLocaleString() : v);

/**
 * Counts a number up (or down) to its new value with an ease-out. Strings and
 * reduced-motion users get the value straight away, and the settled DOM text is
 * always the real value.
 */
export function CountUp({ value, duration = 700 }: { value: string | number; duration?: number }) {
  // In-flight frame of the animation towards `target`; null when settled.
  const [frame, setFrame] = useState<{ target: number; current: number } | null>(null);
  const previous = useRef<number>(0);

  useEffect(() => {
    if (typeof value !== 'number') return;
    const start = previous.current;
    previous.current = value;
    if (start === value || !canAnimate()) return;
    const t0 = performance.now();
    let id = requestAnimationFrame(function step(t) {
      const p = Math.min(1, (t - t0) / duration);
      setFrame(p < 1 ? { target: value, current: Math.round(start + (value - start) * (1 - Math.pow(1 - p, 3))) } : null);
      if (p < 1) id = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(id);
  }, [value, duration]);

  return <>{frame && frame.target === value ? format(frame.current) : format(value)}</>;
}
