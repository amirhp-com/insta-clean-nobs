// One stroke icon set, 24px grid, drawn for this app.
import type { JSX } from 'preact';

const P: Record<string, string> = {
  review: 'M4 6h10M4 12h10M4 18h7M17 15l2 2 3-4',
  scan: 'M3 12a9 9 0 1 0 9-9M12 7a5 5 0 1 0 5 5M12 12l6.5-6.5',
  queue: 'M12 7v5l3 2M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9z',
  history: 'M4 4v5h5M4.6 15a8 8 0 1 0 1.5-8.4L4 9M12 8v4l3 2',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.8z',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
  comment: 'M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  dm: 'M3.5 6.5h17v11h-17zM3.5 7l8.5 6 8.5-6',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20',
  filter: 'M4 6h16M7 12h10M10 18h4',
  sort: 'M7 4v16M3.5 16.5 7 20l3.5-3.5M17 20V4M13.5 7.5 17 4l3.5 3.5',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 4.5v15l12-7.5z',
  stop: 'M6 6h12v12H6z',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  shield: 'M12 3l7 3v5.5c0 4.4-3 8.2-7 9.5-4-1.3-7-5.1-7-9.5V6z',
  download: 'M12 4v11M7 10.5l5 5 5-5M5 20h14',
  upload: 'M12 20V9M7 13.5l5-5 5 5M5 4h14',
  send: 'M21 3 10 14M21 3l-7 18-4-7-7-4z',
  alert: 'M12 3.5 22 20H2zM12 10v4.5M12 17.5v.01',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 7.5v.01',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  chevron: 'M9 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
  retry: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  verified: 'M12 2.8l2.3 1.7 2.8-.1.9 2.7 2.3 1.6-.9 2.7.9 2.7-2.3 1.6-.9 2.7-2.8-.1L12 21.2l-2.3-1.7-2.8.1-.9-2.7-2.3-1.6.9-2.7-.9-2.7 2.3-1.6.9-2.7 2.8.1zM8.5 12l2.5 2.5 4.5-5',
  moon: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  file: 'M14 3H6v18h12V7zM14 3v4h4',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
};

export type IconName = keyof typeof P;

export function Icon({ name, size = 20, class: cls, filled }: { name: IconName; size?: number; class?: string; filled?: boolean }): JSX.Element {
  return (
    <svg
      class={cls ? `ico ${cls}` : 'ico'}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={P[name]} />
    </svg>
  );
}

let markId = 0;

/** App mark: gradient tile, ghost cut by a diagonal swipe. */
export function AppMark({ size = 32 }: { size?: number }): JSX.Element {
  const id = `icnm${++markId}`;
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false" class="mark">
      <defs>
        <linearGradient id={`${id}g`} x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0" stop-color="#FF6A55" />
          <stop offset="1" stop-color="#8B5CF6" />
        </linearGradient>
        <mask id={`${id}m`} maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48">
          <rect width="48" height="48" fill="#fff" />
          <path d="M40.5 9 21 43" stroke="#000" stroke-width="7.5" stroke-linecap="round" />
        </mask>
      </defs>
      <rect width="48" height="48" rx="13" fill={`url(#${id}g)`} />
      <g mask={`url(#${id}m)`}>
        <path
          d="M22 10c-6.1 0-11 4.6-11 10.8V37l3.67-2.7 3.67 2.7 3.67-2.7 3.66 2.7 3.67-2.7 3.66 2.7V20.8C33 14.6 28.1 10 22 10z"
          fill="#fff"
        />
        <circle cx="18" cy="21.5" r="2" fill="#5b3bd6" />
        <circle cx="26" cy="21.5" r="2" fill="#5b3bd6" />
      </g>
      <path d="M40.5 9 21 43" stroke="#fff" stroke-width="2.6" stroke-linecap="round" />
    </svg>
  );
}
