export const now = (): number => Date.now();

export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(t);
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
