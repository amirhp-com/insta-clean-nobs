import { describe, expect, it } from 'vitest';
import { PACING_PRESETS } from '../src/defaults';
import {
  actionDelayMs,
  activeHoursPerDay,
  batchPauseMs,
  capResumeAt,
  cooldownMs,
  DAY,
  dayKey,
  estimateBreakdown,
  HOUR,
  MINUTE,
  nextActiveTime,
  nextLocalMidnight,
} from '../src/queue/pacer';

const at = (d: number, h: number, m = 0): number => new Date(2026, 0, d, h, m).getTime();
const safe = PACING_PRESETS.safe;

describe('pacer', () => {
  it('formats local day keys and finds the next midnight', () => {
    expect(dayKey(at(5, 23, 59))).toBe('2026-01-05');
    expect(dayKey(at(6, 0, 1))).toBe('2026-01-06');
    expect(nextLocalMidnight(at(5, 13, 30))).toBe(at(6, 0));
    expect(nextLocalMidnight(at(31, 23, 0))).toBe(new Date(2026, 1, 1).getTime());
  });

  it('waits a random 5 to 30 minutes past midnight after a cap', () => {
    expect(capResumeAt(at(5, 18), () => 0)).toBe(at(6, 0, 5));
    expect(capResumeAt(at(5, 18), () => 0.999999)).toBeLessThanOrEqual(at(6, 0, 30));
  });

  it('finds the next active time', () => {
    const win = { start: 9, end: 17 };
    expect(nextActiveTime(at(5, 10), win)).toBe(at(5, 10));
    expect(nextActiveTime(at(5, 7), win)).toBe(at(5, 9));
    expect(nextActiveTime(at(5, 17), win)).toBe(at(6, 9));
    expect(nextActiveTime(at(5, 20), win)).toBe(at(6, 9));
    expect(nextActiveTime(at(5, 3), null)).toBe(at(5, 3));
    expect(nextActiveTime(at(5, 23, 30), { start: 8, end: 24 })).toBe(at(5, 23, 30));
    expect(nextActiveTime(at(5, 2), { start: 8, end: 24 })).toBe(at(5, 8));
  });

  it('handles windows that wrap over midnight', () => {
    const night = { start: 22, end: 6 };
    expect(nextActiveTime(at(5, 23), night)).toBe(at(5, 23));
    expect(nextActiveTime(at(5, 3), night)).toBe(at(5, 3));
    expect(nextActiveTime(at(5, 12), night)).toBe(at(5, 22));
    expect(activeHoursPerDay(night)).toBe(8);
    expect(activeHoursPerDay({ start: 8, end: 24 })).toBe(16);
    expect(activeHoursPerDay(null)).toBe(24);
  });

  it('keeps delays and batch pauses in range', () => {
    expect(actionDelayMs(safe, () => 0)).toBe(60_000);
    expect(actionDelayMs(safe, () => 0.999999)).toBeLessThanOrEqual(150_000);
    expect(batchPauseMs(safe, () => 0)).toBe(24 * MINUTE);
    expect(batchPauseMs(safe, () => 0.999999)).toBeLessThanOrEqual(36 * MINUTE);
  });

  it('doubles the cooldown per hit up to a day', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => cooldownMs(n) / MINUTE)).toEqual([30, 60, 120, 240, 480, 960, 1440]);
    expect(cooldownMs(20)).toBe(DAY);
  });

  it('estimates a cap-bound run in days', () => {
    const e = estimateBreakdown(3000, 'remove_follower', safe);
    expect(e.perDay).toBe(150);
    expect(e.capBound).toBe(true);
    expect(e.days).toBe(20);
    expect(e.totalMs / DAY).toBeGreaterThan(19);
    expect(e.totalMs / DAY).toBeLessThan(21);
  });

  it('estimates a short run in minutes and a time-bound day', () => {
    const short = estimateBreakdown(10, 'remove_follower', safe);
    expect(short.days).toBe(1);
    expect(short.batchPauses).toBe(0);
    expect(short.totalMs / MINUTE).toBeCloseTo(17.75, 1);

    const loose = { ...safe, dailyCaps: { ...safe.dailyCaps, remove_follower: 100_000 }, activeHours: null };
    const e = estimateBreakdown(1000, 'remove_follower', loose);
    expect(e.capBound).toBe(false);
    expect(e.perDay).toBeGreaterThan(300);
    expect(e.perDay).toBeLessThan(400);
    expect(e.totalMs).toBeGreaterThan(2 * DAY);
  });

  it('returns zero for nothing and infinity for a zero cap', () => {
    expect(estimateBreakdown(0, 'block', safe).totalMs).toBe(0);
    const none = { ...safe, dailyCaps: { ...safe.dailyCaps, block: 0 } };
    expect(estimateBreakdown(5, 'block', none).totalMs).toBe(Infinity);
    expect(HOUR).toBe(3_600_000);
  });
});
