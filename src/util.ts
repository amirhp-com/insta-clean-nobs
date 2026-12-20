export const now = (): number => Date.now();

/**
 * Browsers hold back timers in a background tab, down to once a minute. Timers in a worker keep their time,
 * so long waits run on both and the first one wins. Where a worker is not allowed the normal timer is left.
 */
let clock: Worker | null | undefined;
const rings = new Map<number, () => void>();
let ringId = 0;

const workerClock = (): Worker | null => {
  if (clock !== undefined) return clock;
  clock = null;
  try {
    const src = 'const t={};onmessage=({data:[i,ms]})=>{clearTimeout(t[i]);delete t[i];if(ms>=0)t[i]=setTimeout(()=>{delete t[i];postMessage(i)},ms)}';
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.onmessage = (e: MessageEvent<number>) => rings.get(e.data)?.();
    w.onerror = () => (clock = null);
    clock = w;
  } catch {
    // blocked by the page or not supported
  }
  return clock;
};

/** setTimeout that stays on time in a background tab; returns the cancel function */
const after = (ms: number, fn: () => void): (() => void) => {
  const w = ms >= 1000 ? workerClock() : null;
  const id = ++ringId;
  const cancel = (): void => {
    clearTimeout(t);
    if (rings.delete(id)) w?.postMessage([id, -1]);
  };
  const ring = (): void => {
    cancel();
    fn();
  };
  const t = setTimeout(ring, ms);
  if (w) {
    rings.set(id, ring);
    w.postMessage([id, ms]);
  }
  return cancel;
};

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    const cancel = after(Math.max(0, ms), () => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    });
    const onAbort = () => {
      cancel();
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** random float in [min, max) */
export const rand = (min: number, max: number, random: () => number = Math.random): number =>
  min + (max - min) * random();

export const uid = (): string =>
  now().toString(36) + Math.random().toString(36).slice(2, 8);

export const isAbort = (e: unknown): boolean =>
  e instanceof DOMException && e.name === 'AbortError';

type Handler<T> = (payload: T) => void;

/** tiny typed event emitter */
export class Emitter<E extends Record<string, unknown>> {
  private map = new Map<keyof E, Set<Handler<any>>>();
  on<K extends keyof E>(type: K, fn: Handler<E[K]>): () => void {
    if (!this.map.has(type)) this.map.set(type, new Set());
    this.map.get(type)!.add(fn);
    return () => this.off(type, fn);
  }
  off<K extends keyof E>(type: K, fn: Handler<E[K]>): void {
    this.map.get(type)?.delete(fn);
  }
  emit<K extends keyof E>(type: K, payload: E[K]): void {
    for (const fn of [...(this.map.get(type) ?? [])]) {
      try {
        fn(payload);
      } catch (e) {
        console.error('[icn] listener failed', e);
      }
    }
  }
}

export const fmtCount = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  : n >= 10_000 ? `${Math.round(n / 1000)}K`
  : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`
  : String(n);

export const fmtDuration = (ms: number): string => {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${Math.max(1, m)} min`;
  const h = Math.round(m / 6) / 10;
  if (h < 48) return `${h} h`;
  return `${Math.round((h / 24) * 10) / 10} days`;
};

export const fmtDate = (ms?: number): string =>
  ms ? new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
