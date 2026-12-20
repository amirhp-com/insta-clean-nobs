// Pure pacing math: delays, batch pauses, day boundaries, active hours, cooldowns, estimates.
// Everything takes `now` / `random` as arguments so it can be tested without clocks.
import type { ActionType, PacingSettings } from '../types';
import { rand } from '../util';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** cooldown after the first rate-limit hit; doubles per consecutive hit */
export const COOLDOWN_BASE_MS = 30 * MINUTE;
export const COOLDOWN_MAX_MS = DAY;
/** wait after Instagram seems to ignore actions */
export const SILENT_BLOCK_COOLDOWN_MS = 12 * HOUR;
/** rough time one act() request takes, added to the random gap in estimates */
export const ACTION_OVERHEAD_MS = 1500;

const pad = (n: number): string => String(n).padStart(2, '0');

/** local calendar day, e.g. 2026-03-09 */
export const dayKey = (t: number): string => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** ms epoch of the next local midnight after `t` */
export const nextLocalMidnight = (t: number): number => {
  const d = new Date(t);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
};

/** when a daily cap is hit: shortly after midnight, at a random minute so it doesn't look scripted */
export const capResumeAt = (t: number, random: () => number = Math.random): number =>
  nextLocalMidnight(t) + Math.round(rand(5, 30, random) * MINUTE);

const isOpen = (hour: number, start: number, end: number): boolean => {
  if (start === end) return true;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
};

/**
 * Earliest time >= t inside the active window [start, end) (local hours, end may be 24,
 * start > end wraps over midnight). Returns t itself when already inside or there is no window.
 */
export const nextActiveTime = (t: number, hours: PacingSettings['activeHours']): number => {
  if (!hours) return t;
  const d = new Date(t);
  const h = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
  if (isOpen(h, hours.start, hours.end)) return t;
  const open = new Date(t);
  open.setHours(hours.start, 0, 0, 0);
  if (open.getTime() <= t) open.setDate(open.getDate() + 1);
  return open.getTime();
};

/** hours per day the window is open */
export const activeHoursPerDay = (hours: PacingSettings['activeHours']): number => {
  if (!hours || hours.start === hours.end) return 24;
  return hours.start < hours.end ? hours.end - hours.start : 24 - hours.start + hours.end;
};

/** random gap between two actions */
export const actionDelayMs = (p: PacingSettings, random: () => number = Math.random): number => {
  const lo = Math.max(0, Math.min(p.minDelaySec, p.maxDelaySec));
  const hi = Math.max(p.minDelaySec, p.maxDelaySec);
  return Math.round(rand(lo, hi, random) * 1000);
};

/** long break after a batch: batchPauseMin ± 20% */
export const batchPauseMs = (p: PacingSettings, random: () => number = Math.random): number =>
  Math.round(p.batchPauseMin * MINUTE * rand(0.8, 1.2, random));

/** cooldown for the n-th consecutive rate-limit hit (n >= 1) */
export const cooldownMs = (hits: number, base: number = COOLDOWN_BASE_MS): number =>
  Math.min(COOLDOWN_MAX_MS, Math.max(MINUTE, base) * 2 ** Math.max(0, hits - 1));

/** backoff before retrying an item after a network error */
export const networkBackoffMs = (attempt: number, random: () => number = Math.random): number =>
  Math.round(30_000 * 2 ** Math.max(0, attempt - 1) * rand(0.8, 1.2, random));

export interface DurationEstimate {
  count: number;
  /** average gap per action including request time */
  avgDelayMs: number;
  /** length of one batch pause */
  batchPauseMs: number;
  /** how many batch pauses over the whole run */
  batchPauses: number;
  /** hours per day actions may run */
  activeHours: number;
  /** actions per day after caps and active hours */
  perDay: number;
  /** calendar days the run touches */
  days: number;
  /** true when the daily cap, not the active window, limits a day */
  capBound: boolean;
  totalMs: number;
}

/** realistic wall-clock estimate for `count` actions of `type` */
export function estimateBreakdown(count: number, type: ActionType, p: PacingSettings): DurationEstimate {
  const avgDelayMs = ((p.minDelaySec + p.maxDelaySec) / 2) * 1000 + ACTION_OVERHEAD_MS;
  const pauseMs = p.batchPauseMin * MINUTE;
  const batch = Math.max(1, p.batchSize);
  const hours = activeHoursPerDay(p.activeHours);
  const cap = p.dailyCaps[type] ?? Infinity;
  const base = { count, avgDelayMs, batchPauseMs: pauseMs, activeHours: hours };
  if (count <= 0) return { ...base, batchPauses: 0, perDay: 0, days: 0, capBound: false, totalMs: 0 };
  if (cap <= 0) return { ...base, batchPauses: 0, perDay: 0, days: Infinity, capBound: true, totalMs: Infinity };

  const byTime = Math.max(1, Math.floor((hours * HOUR) / (avgDelayMs + pauseMs / batch)));
  const perDay = Math.min(cap, byTime);
  const days = Math.ceil(count / perDay);
  const pausesIn = (n: number): number => Math.floor(Math.max(0, n - 1) / batch);
  const lastDay = count - (days - 1) * perDay;
  const totalMs = (days - 1) * DAY + lastDay * avgDelayMs + pausesIn(lastDay) * pauseMs;
  const batchPauses = (days - 1) * pausesIn(perDay) + pausesIn(lastDay);
  return { ...base, batchPauses, perDay, days, capBound: cap <= byTime, totalMs };
}
