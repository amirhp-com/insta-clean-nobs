// Windowed list with fixed row height: only the visible rows (plus a few) are in the DOM.
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';

interface Props<T> {
  items: T[];
  /** fixed height, or one per item */
  rowHeight: number | ((item: T, index: number) => number);
  render: (item: T, index: number) => ComponentChildren;
  getKey: (item: T) => string;
  /** when this changes the list jumps back to the top */
  resetKey?: unknown;
  overscan?: number;
  label: string;
  class?: string;
  /** extra space at the end so the last row clears floating bars */
  padEnd?: number;
}

export function VirtualList<T>({ items, rowHeight, render, getKey, resetKey, overscan = 5, label, class: cls, padEnd = 0 }: Props<T>): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(800);
  const frame = useRef(0);

  useLayoutEffect(() => {
    const el = ref.current!;
    setHeight(el.clientHeight || 800);
    const ro = new ResizeObserver(() => setHeight(el.clientHeight || 800));
    ro.observe(el);
    const onScroll = () => {
      if (frame.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        setTop(el.scrollTop);
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame.current);
    };
  }, []);

  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
    setTop(0);
  }, [resetKey]);

  const n = items.length;
  // offsets[i] = top of item i, offsets[n] = total height
  const offsets = useMemo(() => {
    const out = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) out[i + 1] = out[i] + (typeof rowHeight === 'number' ? rowHeight : rowHeight(items[i], i));
    return out;
  }, [items, rowHeight]);
  /** first item whose bottom is below y */
  const indexAt = (y: number): number => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid + 1] <= y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const start = Math.max(0, indexAt(top) - overscan);
  const end = Math.min(n, indexAt(top + height) + 1 + overscan);
  const rows: JSX.Element[] = [];
  for (let i = start; i < end; i++) {
    const it = items[i];
    rows.push(
      <div
        key={getKey(it)}
        class="vrow"
        role="listitem"
        aria-setsize={n}
        aria-posinset={i + 1}
        style={{ transform: `translateY(${offsets[i]}px)`, height: `${offsets[i + 1] - offsets[i]}px` }}
      >
        {render(it, i)}
      </div>,
    );
  }
  return (
    <div ref={ref} class={cls ? `vlist ${cls}` : 'vlist'} role="list" aria-label={label} tabIndex={-1}>
      <div class="vlist__inner" style={{ height: `${offsets[n] + padEnd}px` }}>
        {rows}
      </div>
    </div>
  );
}
