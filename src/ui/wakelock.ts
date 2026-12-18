// Keeps the screen on while a scan or run is working. The browser drops the lock when the tab hides,
// so it is taken again when the tab comes back.
let sentinel: WakeLockSentinel | null = null;
let wanted = false;
let listening = false;

export const wakeLockSupported = (): boolean => typeof navigator !== 'undefined' && 'wakeLock' in navigator;

async function acquire(): Promise<void> {
  if (sentinel || !wakeLockSupported() || document.visibilityState !== 'visible') return;
  try {
    sentinel = await navigator.wakeLock.request('screen');
    sentinel.addEventListener('release', () => {
      sentinel = null;
    });
  } catch {
    sentinel = null;
  }
}

export function setWakeLock(on: boolean): void {
  wanted = on;
  if (!listening) {
    listening = true;
    document.addEventListener('visibilitychange', () => {
      if (wanted && document.visibilityState === 'visible') void acquire();
    });
  }
  if (on) void acquire();
  else if (sentinel) {
    const s = sentinel;
    sentinel = null;
    s.release().catch(() => {});
  }
}

export const wakeLockHeld = (): boolean => !!sentinel;
