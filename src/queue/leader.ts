// Only one tab may act on Instagram at a time. The tab holding the Web Lock is the leader;
// other tabs queue for the lock and take over when the leader tab closes.
import { isAbort } from '../util';

interface LockLike {
  request(name: string, options: { signal?: AbortSignal }, fn: () => Promise<void>): Promise<void>;
}

const lockManager = (): LockLike | undefined => {
  try {
    const locks = (globalThis.navigator as { locks?: LockLike | null } | undefined)?.locks;
    return locks && typeof locks.request === 'function' ? locks : undefined;
  } catch {
    return undefined;
  }
};

export const hasWebLocks = (): boolean => !!lockManager();

/**
 * Run `fn` while holding the named lock. Without Web Locks it just runs.
 * Resolves false when `signal` aborts before the lock was granted.
 */
export async function runAsLeader(name: string, fn: () => Promise<void>, signal?: AbortSignal): Promise<boolean> {
  const locks = lockManager();
  if (!locks) {
    await fn();
    return true;
  }
  let granted = false;
  try {
    await locks.request(name, { signal }, async () => {
      granted = true;
      await fn();
    });
    return true;
  } catch (e) {
    if (!granted && (isAbort(e) || signal?.aborted)) return false;
    throw e;
  }
}
