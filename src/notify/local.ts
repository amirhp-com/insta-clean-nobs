import { bus } from '../events';
import { getSettings } from '../store/db';

async function show(title: string, body: string): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  // while the tab is visible the in-app toasts are enough
  if (typeof document !== 'undefined' && !document.hidden) return;
  if (!(await getSettings()).notifyLocal) return;
  try {
    new Notification(title, { body, tag: 'icn' });
  } catch {}
}

/** Browser notifications for alerts, when allowed. Returns an unsubscribe function. */
export function attachLocalNotifications(): () => void {
  const offs = [
    bus.on('alert', (a) => {
      if (a.level === 'warn' || a.level === 'error') void show(a.title, a.body);
    }),
    bus.on('run:done', (r) => {
      void show('Run finished', `${r.done} done, ${r.failed} failed, ${r.skipped} skipped`);
    }),
  ];
  return () => offs.forEach((off) => off());
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  try {
    return (await Notification.requestPermission()) === 'granted';
  } catch {
    return false;
  }
}
