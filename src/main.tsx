// Entry point: mounts the launcher and the overlay app inside a closed Shadow DOM on instagram.com.
import { render } from 'preact';
import css from './ui/styles.css?inline';
import type { IgApi } from './types';
import { createIgApi } from './ig/api';
import { Scanner } from './scan/scanner';
import { Scheduler } from './queue/scheduler';
import { attachTelegram } from './notify/telegram';
import { attachLocalNotifications } from './notify/local';
import { Root } from './ui/app';
import { getScanState, saveScanState } from './store/db';
import { initState, isOpen, route, type Route } from './ui/state';

const HOST_ID = 'icn-host';
const FLAG = '__icnMounted';

/** Stand-in when the API client can't be created: every call rejects, the UI shows a friendly message. */
const unavailableApi = (err: unknown): IgApi =>
  new Proxy({} as IgApi, {
    get: (_t, prop) => (prop === 'then' ? undefined : () => Promise.reject(err instanceof Error ? err : new Error(String(err)))),
  });

function createServices() {
  let base = '';
  try {
    base = localStorage.getItem('icn:apiBase') ?? '';
  } catch {}
  let api: IgApi;
  try {
    api = createIgApi({ base });
  } catch (e) {
    api = unavailableApi(e);
  }
  const scanner = new Scanner(api);
  const scheduler = new Scheduler(api);
  return { api, scanner, scheduler };
}

/** a scan that was running when the tab closed is paused now; the user resumes it */
async function settleScanState(): Promise<void> {
  try {
    const st = await getScanState();
    let changed = false;
    for (const p of Object.values(st.phases)) {
      if (p.status === 'running') {
        p.status = 'paused';
        changed = true;
      }
    }
    if (changed) await saveScanState(st);
  } catch {}
}

export interface MountOptions {
  /** open the overlay right away (dev page) */
  open?: boolean;
  route?: Route;
}

export function mount(opts: MountOptions = {}): void {
  const w = window as unknown as Record<string, unknown>;
  if (w[FLAG] || document.getElementById(HOST_ID)) return;
  w[FLAG] = true;

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute('style', 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483646;');
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = css;
  const container = document.createElement('div');
  shadow.append(style, container);
  // documentElement survives Instagram's SPA re-renders of <body>
  document.documentElement.append(host);
  setInterval(() => {
    if (!host.isConnected) document.documentElement.append(host);
  }, 2000);

  const services = createServices();
  if (opts.route) route.value = opts.route;
  if (opts.open) isOpen.value = true;
  render(<Root />, container);

  void settleScanState().then(() => initState(services)).then(() => {
    if (opts.route && opts.route !== 'welcome' && route.value === 'welcome') return;
    if (opts.route) route.value = opts.route;
  });

  const safely = (label: string, fn: () => unknown) => {
    try {
      const r = fn();
      if (r instanceof Promise) r.catch((e) => console.warn(`[icn] ${label}`, e));
    } catch (e) {
      console.warn(`[icn] ${label}`, e);
    }
  };
  safely('scheduler', () => services.scheduler.start());
  safely('telegram', () => attachTelegram(services.scheduler));
  safely('notifications', () => attachLocalNotifications());
}

if (/(^|\.)instagram\.com$/.test(location.hostname) && window.top === window.self) mount();
