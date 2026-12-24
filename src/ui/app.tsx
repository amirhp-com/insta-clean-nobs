import { effect } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Badge, Toasts } from './components';
import { AppMark, Icon, type IconName } from './icons';
import { activeRun, busy, ensureData, isOpen, nowTick, route, scanRunning, settings, settingsLoaded, theme, type Route } from './state';
import { AboutScreen } from './screens/about';
import { HistoryScreen } from './screens/history';
import { QueueScreen } from './screens/queue';
import { ReviewScreen } from './screens/review';
import { ScanScreen } from './screens/scan';
import { SettingsScreen, WelcomeScreen } from './screens/settings';
import { setWakeLock } from './wakelock';

const NAV: { id: Route; label: string; icon: IconName }[] = [
  { id: 'review', label: 'Review', icon: 'review' },
  { id: 'scan', label: 'Scan', icon: 'scan' },
  { id: 'queue', label: 'Queue', icon: 'queue' },
  { id: 'history', label: 'History', icon: 'history' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
  { id: 'about', label: 'About', icon: 'info' },
];

const SCREENS: Record<Route, () => preact.JSX.Element> = {
  welcome: WelcomeScreen,
  review: ReviewScreen,
  scan: ScanScreen,
  queue: QueueScreen,
  history: HistoryScreen,
  settings: SettingsScreen,
  about: AboutScreen,
};

function NavItems({ kind }: { kind: 'side' | 'tabbar' }) {
  const r = route.value;
  return (
    <>
      {NAV.map((n) => {
        const live = (n.id === 'scan' && scanRunning.value) || (n.id === 'queue' && activeRun.value?.status === 'running');
        return (
          <button
            type="button"
            class={`${kind}__item`}
            aria-current={r === n.id ? 'page' : undefined}
            onClick={() => (route.value = n.id)}
          >
            <span class="nav-ico">
              <Icon name={n.icon} size={22} />
              {live && <span class="live-dot" aria-label="active" />}
            </span>
            <span class={`${kind}__label`}>{n.label}</span>
          </button>
        );
      })}
    </>
  );
}

function Overlay({ onClose }: { onClose: () => void }) {
  const r = route.value;
  const welcome = r === 'welcome';
  const Screen = SCREENS[r];
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), []);
  const title = welcome ? 'Welcome' : NAV.find((n) => n.id === r)?.label;
  return (
    <div
      class={welcome ? 'app app--welcome' : 'app'}
      role="dialog"
      aria-modal="true"
      aria-label="Insta Clean NoBS"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) onClose();
      }}
    >
      {!welcome && (
        <aside class="side">
          <div class="brand">
            <AppMark size={30} />
            <span class="brand__name">Insta Clean NoBS</span>
            <button type="button" class="icon-btn" aria-label="Close" onClick={onClose}>
              <Icon name="close" />
            </button>
          </div>
          <nav class="side__nav" aria-label="Sections">
            <NavItems kind="side" />
          </nav>
          {settings.value.dryRun && (
            <button type="button" class="side__dry" onClick={() => (route.value = 'settings')}>
              <Badge tone="accent">Dry run on</Badge>
              <span>Nothing changes on Instagram</span>
            </button>
          )}
        </aside>
      )}
      <header class="top">
        <AppMark size={28} />
        <span class="top__title">{title}</span>
        {settings.value.dryRun && !welcome && (
          <button type="button" class="top__dry" onClick={() => (route.value = 'settings')} aria-label="Dry run is on. Open settings">
            <Badge tone="accent">Dry run</Badge>
          </button>
        )}
        <button ref={closeRef} type="button" class="icon-btn top__close" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <main class="main">
        <Screen />
      </main>
      {!welcome && (
        <nav class="tabbar" aria-label="Sections">
          <NavItems kind="tabbar" />
        </nav>
      )}
    </div>
  );
}

const POS_KEY = 'icn:launcherPos';
const readPos = (): { x: number; y: number } => {
  try {
    const p = JSON.parse(localStorage.getItem(POS_KEY) ?? '');
    if (typeof p?.x === 'number' && typeof p?.y === 'number') return p;
  } catch {}
  return { x: 16, y: 84 };
};

/** Floating button. Drag to move (position is remembered), tap to open. */
function Launcher({ onOpen }: { onOpen: () => void }) {
  const [pos, setPos] = useState(readPos);
  const drag = useRef<{ sx: number; sy: number; x: number; y: number; moved: boolean } | null>(null);
  const suppress = useRef(false);
  const clamp = (v: number, max: number) => Math.max(8, Math.min(max, v));
  return (
    <button
      type="button"
      class="launcher"
      aria-label="Open Insta Clean NoBS"
      title="Insta Clean NoBS"
      style={{ '--lx': `${pos.x}px`, '--ly': `${pos.y}px` } as preact.JSX.CSSProperties}
      onPointerDown={(e) => {
        drag.current = { sx: e.clientX, sy: e.clientY, x: pos.x, y: pos.y, moved: false };
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dx = e.clientX - d.sx;
        const dy = e.clientY - d.sy;
        if (!d.moved && Math.hypot(dx, dy) < 6) return;
        d.moved = true;
        setPos({ x: clamp(d.x - dx, window.innerWidth - 64), y: clamp(d.y - dy, window.innerHeight - 64) });
      }}
      onPointerUp={() => {
        if (drag.current?.moved) {
          suppress.current = true;
          setTimeout(() => (suppress.current = false), 50);
          setPos((p) => {
            try {
              localStorage.setItem(POS_KEY, JSON.stringify(p));
            } catch {}
            return p;
          });
        }
        drag.current = null;
      }}
      onPointerCancel={() => (drag.current = null)}
      onClick={() => {
        if (suppress.current) return;
        onOpen();
      }}
    >
      <AppMark size={52} />
      {busy.value && <span class="launcher__live" aria-hidden="true" />}
    </button>
  );
}

export function Root() {
  const open = isOpen.value;
  const launcherRef = useRef<HTMLDivElement>(null);

  useEffect(() => effect(() => setWakeLock(busy.value)), []);

  useEffect(() => {
    if (!open) return;
    ensureData();
    const t = setInterval(() => (nowTick.value = Date.now()), 1000);
    const html = document.documentElement;
    const prev = html.style.overflow;
    html.style.overflow = 'hidden';
    return () => {
      clearInterval(t);
      html.style.overflow = prev;
    };
  }, [open]);

  const close = () => {
    isOpen.value = false;
    setTimeout(() => launcherRef.current?.querySelector<HTMLElement>('.launcher')?.focus(), 0);
  };

  return (
    <div class="icn" data-theme={theme.value} ref={launcherRef}>
      {!open && settingsLoaded.value && <Launcher onOpen={() => (isOpen.value = true)} />}
      {open && <Overlay onClose={close} />}
      <Toasts />
    </div>
  );
}
