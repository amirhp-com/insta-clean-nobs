import type { Account, ProtectReason } from '../types';

/** Reasons an account must not be suggested, unless the user overrides them. */
export function protectionsFor(a: Account): ProtectReason[] {
  const out: ProtectReason[] = [];
  if (a.followsMe && a.iFollow) out.push('mutual');
  if (a.isVerified) out.push('verified');
  const e = a.engagement;
  if (e.likes > 0 || e.comments > 0 || e.storyViews > 0) out.push('engaged');
  if (e.dmThread) out.push('dm');
  if (a.kept) out.push('kept');
  return out;
}

const VOWELS = /[aeiouyáéíóú]/;

/** Long digit runs, vowel-less strings or letter/digit soup that look machine-made. */
export function looksGenerated(username: string): boolean {
  const u = username.toLowerCase();
  if (u.length < 6) return false;
  if (/\d{6,}/.test(u)) return true;
  const alnum = u.replace(/[._]/g, '');
  const digits = (alnum.match(/\d/g) ?? []).length;
  if (alnum.length >= 8 && digits / alnum.length >= 0.6) return true;
  for (const part of u.split(/[._\d]+/)) {
    if (part.length >= 6 && !VOWELS.test(part)) return true;
    if (/[^aeiouy]{6,}/.test(part) && part.length >= 7) return true;
  }
  let flips = 0;
  for (let i = 1; i < alnum.length; i++) {
    const a = alnum.charCodeAt(i - 1) <= 57;
    const b = alnum.charCodeAt(i) <= 57;
    if (a !== b) flips++;
  }
  return alnum.length >= 8 && flips >= 5;
}

/** 1200 -> "1.2K", 7500 -> "7.5K", 12000 -> "12K", 950 -> "950" */
export function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10000) return `${Math.round(n / 100) / 10}K`;
  if (n < 1e6) return `${Math.round(n / 1000)}K`;
  return `${Math.round(n / 1e5) / 10}M`;
}
