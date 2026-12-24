// Small shared building blocks.
import { signal } from '@preact/signals';
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon, type IconName } from './icons';
import { dismissToast, nowTick, toasts } from './state';
import { fmtCount } from '../util';
import { fmtCountdown, hueOf, initials, scoreLevel, type Tone } from './model';

let uidN = 0;
export const useId = (prefix = 'f'): string => {
  const ref = useRef<string>();
  if (!ref.current) ref.current = `${prefix}${++uidN}`;
  return ref.current;
};

export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: ComponentChildren; disabled?: boolean }) {
  const id = useId('t');
  return (
    <div class="toggle-row">
      <div class="toggle-row__text">
        <span id={id} class="toggle-row__label">{props.label}</span>
        {props.hint && <span class="toggle-row__hint">{props.hint}</span>}
      </div>
      <button
        type="button"
        role="switch"
        class="switch"
        aria-checked={props.checked}
        aria-labelledby={id}
        disabled={props.disabled}
        onClick={() => props.onChange(!props.checked)}
      >
        <span class="switch__knob" />
      </button>
    </div>
  );
}

export function Segmented<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div class="seg" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          type="button"
          role="radio"
          aria-checked={o.value === props.value}
          class="seg__opt"
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Badge({ tone = 'neutral', children, icon }: { tone?: Tone; children: ComponentChildren; icon?: IconName }) {
  return (
    <span class={`badge badge--${tone}`}>
      {icon && <Icon name={icon} size={12} />}
      {children}
    </span>
  );
}

const focusables = (el: HTMLElement): HTMLElement[] =>
  [...el.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(
    (x) => !(x as HTMLButtonElement).disabled,
  );

/** Bottom sheet on phones, centered dialog on wide screens. Traps focus, Esc closes, restores focus. */
export function Sheet(props: { title: string; onClose: () => void; children: ComponentChildren; footer?: ComponentChildren; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId('sh');
  useEffect(() => {
    const el = ref.current!;
    const root = el.getRootNode() as ShadowRoot | Document;
    const prev = root.activeElement as HTMLElement | null;
    (focusables(el)[0] ?? el).focus();
    return () => prev?.focus?.();
  }, []);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      props.onClose();
    } else if (e.key === 'Tab') {
      const list = focusables(ref.current!);
      if (!list.length) return;
      const root = ref.current!.getRootNode() as ShadowRoot | Document;
      const active = root.activeElement;
      if (e.shiftKey && active === list[0]) {
        e.preventDefault();
        list[list.length - 1].focus();
      } else if (!e.shiftKey && active === list[list.length - 1]) {
        e.preventDefault();
        list[0].focus();
      }
    }
  };
  return (
    <div class="scrim" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div
        ref={ref}
        class={props.wide ? 'sheet sheet--wide' : 'sheet'}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKey}
      >
        <div class="sheet__grip" aria-hidden="true" />
        <header class="sheet__head">
          <h2 id={titleId} class="sheet__title">{props.title}</h2>
          <button type="button" class="icon-btn" aria-label="Close" onClick={props.onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div class="sheet__body">{props.children}</div>
        {props.footer && <footer class="sheet__foot">{props.footer}</footer>}
      </div>
    </div>
  );
}

export function Toasts() {
  const list = toasts.value;
  return (
    <div class="toasts" role="region" aria-label="Notifications" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} class={`toast toast--${t.level}`} role={t.level === 'error' ? 'alert' : 'status'}>
          <Icon name={t.level === 'success' ? 'check' : t.level === 'info' ? 'info' : 'alert'} size={18} class="toast__icon" />
          <div class="toast__text">
            <strong>{t.title}</strong>
            {t.body && <span>{t.body}</span>}
          </div>
          <button type="button" class="icon-btn icon-btn--sm" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <Icon name="close" size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Instagram CDN links expire; remember the ones that failed so recycled rows don't retry. */
const brokenPics = new Set<string>();

export function Avatar({ url, username, fullName, size = 44, noPic }: { url?: string; username: string; fullName?: string; size?: number; noPic?: boolean }) {
  const [bad, setBad] = useState(!url || noPic || brokenPics.has(url));
  useEffect(() => setBad(!url || !!noPic || brokenPics.has(url)), [url, noPic]);
  const style = { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.36)}px` };
  if (bad || !url) {
    const h = hueOf(username);
    return (
      <span class="avatar avatar--initials" style={{ ...style, '--h': h } as JSX.CSSProperties} aria-hidden="true">
        {initials({ username, fullName })}
      </span>
    );
  }
  return (
    <img
      class="avatar"
      style={style}
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      width={size}
      height={size}
      onError={() => {
        brokenPics.add(url);
        setBad(true);
      }}
    />
  );
}

export function Empty({ icon, title, children, action }: { icon: IconName; title: string; children?: ComponentChildren; action?: ComponentChildren }) {
  return (
    <div class="empty">
      <span class="empty__icon">
        <Icon name={icon} size={26} />
      </span>
      <h3 class="empty__title">{title}</h3>
      {children && <p class="empty__text">{children}</p>}
      {action}
    </div>
  );
}

export function SkeletonRows({ count = 6, height = 72 }: { count?: number; height?: number }) {
  return (
    <div class="skel-list" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, () => (
        <div class="skel-row" style={{ height: `${height}px` }}>
          <span class="skel skel--circle" />
          <span class="skel-row__lines">
            <span class="skel" style={{ width: '42%' }} />
            <span class="skel" style={{ width: '70%' }} />
            <span class="skel" style={{ width: '55%' }} />
          </span>
        </div>
      ))}
    </div>
  );
}

export function ProgressRing({ value, size = 120, stroke = 10, children, label, tone = 'accent' }: { value: number; size?: number; stroke?: number; children?: ComponentChildren; label: string; tone?: Tone }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value || 0));
  return (
    <div class={`ring ring--${tone}`} style={{ width: `${size}px`, height: `${size}px` }} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle class="ring__track" cx={size / 2} cy={size / 2} r={r} stroke-width={stroke} fill="none" />
        <circle
          class="ring__bar"
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke-width={stroke}
          fill="none"
          stroke-linecap="round"
          stroke-dasharray={`${c * v} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div class="ring__center">{children}</div>
    </div>
  );
}

/**
 * A count, shortened when it is long ("3.7K"). Hovering shows the exact number above it, a click or tap swaps it in.
 * `inRow`: inside something clickable, so a mouse click is left to the row (hover is enough there) and only a tap swaps.
 * `plain`: inside a button, only the browser's own tooltip.
 */
export function Num({ n, inRow, plain }: { n: number; inRow?: boolean; plain?: boolean }) {
  const [open, setOpen] = useState(false);
  const short = fmtCount(n);
  const full = n.toLocaleString('en-US');
  if (n < 1000) return <>{short}</>;
  if (plain) return <span title={full}>{short}</span>;
  return (
    <span
      class={open ? 'num is-open' : 'num'}
      data-full={full}
      onClick={(e) => {
        if (inRow && matchMedia('(hover: hover)').matches) return;
        e.stopPropagation();
        setOpen(!open);
      }}
    >
      {open ? full : short}
    </span>
  );
}

/** Ten-tick meter: the ghost score at a glance. */
export function ScoreMeter({ score, threshold }: { score: number; threshold: number }) {
  const level = scoreLevel(score, threshold);
  const on = Math.round(score / 10);
  return (
    <span class={`meter meter--${level}`} role="img" aria-label={`Ghost score ${score} of 100`}>
      <span class="meter__num">{score}</span>
      <span class="meter__ticks" aria-hidden="true">
        {Array.from({ length: 10 }, (_, i) => (
          <i class={i < on ? 'on' : ''} />
        ))}
      </span>
    </span>
  );
}

export function Countdown({ until }: { until: number }) {
  return <span class="tabnum">{fmtCountdown(until - nowTick.value)}</span>;
}

export function Bar({ value, tone = 'accent' }: { value: number; tone?: Tone }) {
  const v = Math.max(0, Math.min(1, value || 0));
  return (
    <span class={`bar bar--${tone}`} aria-hidden="true">
      <span style={{ width: `${v * 100}%` }} />
    </span>
  );
}

export function NumField(props: { label: string; value: number; min?: number; max?: number; step?: number; suffix?: string; onChange: (v: number) => void }) {
  const id = useId('n');
  return (
    <label class="numfield" for={id}>
      <span class="numfield__label">{props.label}</span>
      <span class="numfield__box">
        <input
          id={id}
          type="number"
          inputMode="numeric"
          value={props.value}
          min={props.min}
          max={props.max}
          step={props.step ?? 1}
          onChange={(e) => {
            const input = e.target as HTMLInputElement;
            const n = input.value.trim() === '' ? NaN : Math.round(Number(input.value));
            const v = Number.isFinite(n) ? Math.max(props.min ?? -Infinity, Math.min(props.max ?? Infinity, n)) : props.value;
            // show what is really used, also when the typed number was out of range
            input.value = String(v);
            if (v !== props.value) props.onChange(v);
          }}
        />
        {props.suffix && <span class="numfield__suffix">{props.suffix}</span>}
      </span>
    </label>
  );
}

const FOLD_KEY = 'icn:folded';
const folded = signal<Set<string>>(
  (() => {
    try {
      return new Set<string>(JSON.parse(localStorage.getItem(FOLD_KEY) ?? '[]'));
    } catch {
      return new Set<string>();
    }
  })(),
);
const setFolded = (key: string, on: boolean) => {
  const next = new Set(folded.value);
  if (on) next.add(key);
  else next.delete(key);
  folded.value = next;
  try {
    localStorage.setItem(FOLD_KEY, JSON.stringify([...next]));
  } catch {}
};

/** A titled card folds open and shut from its header; the choice is remembered. */
export function Card({
  title,
  children,
  actions,
  id,
  tone,
  fold = true,
}: {
  title?: string;
  children: ComponentChildren;
  actions?: ComponentChildren;
  id?: string;
  tone?: Tone;
  fold?: boolean;
}) {
  const key = id ?? title ?? '';
  const canFold = fold && !!title;
  const shut = canFold && folded.value.has(key);
  const cls = ['card', tone && `card--${tone}`, shut && 'is-folded'].filter(Boolean).join(' ');
  return (
    <section class={cls} id={id} aria-label={title}>
      {(title || actions) && (
        <header class="card__head">
          {title &&
            (canFold ? (
              <button type="button" class="card__fold" aria-expanded={!shut} onClick={() => setFolded(key, !shut)}>
                <Icon name="chevron" size={16} class="card__chev" />
                <h2 class="card__title">{title}</h2>
              </button>
            ) : (
              <h2 class="card__title">{title}</h2>
            ))}
          {actions}
        </header>
      )}
      {!shut && children}
    </section>
  );
}
