import type { ActionType, Run, ScanState } from '../types';
import { fmtDuration } from '../util';

export const esc = (s: string): string =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const ACTIONS: Record<ActionType, { verb: string; noun: string; label: string }> = {
  remove_follower: { verb: 'remove', noun: 'followers', label: 'Remove follower' },
  unfollow: { verb: 'unfollow', noun: 'accounts', label: 'Unfollow' },
  block: { verb: 'block', noun: 'accounts', label: 'Block' },
  follow: { verb: 'follow', noun: 'accounts', label: 'Follow' },
  unblock: { verb: 'unblock', noun: 'accounts', label: 'Unblock' },
};

export const actionLabel = (t: ActionType): string => ACTIONS[t]?.label ?? t;

/** what the user presses inside the app to reverse an action of this type */
export const undoLabel = (t: ActionType): string =>
  ({
    remove_follower: "Follow them (they won't be re-added as your follower)",
    unfollow: 'Follow again',
    block: 'Unblock',
    follow: 'Unfollow',
    unblock: 'Block again',
  })[t] ?? 'Undo';

export const progressBar = (fraction: number, width = 12): string => {
  const n = Math.max(0, Math.min(width, Math.round(fraction * width)));
  return '▓'.repeat(n) + '░'.repeat(width - n);
};

export const hhmm = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const processed = (r: Run): number => r.done + r.failed + r.skipped;

function etaText(r: Run, now: number): string {
  const n = processed(r);
  if (!r.startedAt || n < 3) return 'calculating';
  const left = r.total - n;
  if (left <= 0) return 'almost done';
  return `~${fmtDuration(((now - r.startedAt) / n) * left)}`;
}

function stateText(r: Run, now: number): string {
  const waiting = r.resumeAt && r.resumeAt > now;
  if (r.status === 'done') return 'finished';
  if (r.status === 'stopped') return 'stopped';
  if (r.status === 'paused') {
    const until = waiting ? ` until ${hhmm(r.resumeAt!)}` : '';
    return `paused${until}${r.pauseReason ? `: ${r.pauseReason}` : ''}`;
  }
  if (waiting && r.resumeAt! - now > 5 * 60_000) return `waiting until ${hhmm(r.resumeAt!)} (${r.pauseReason ?? 'break, daily cap or active hours'})`;
  return 'running';
}

export function runTitle(r: Run): string {
  const a = ACTIONS[r.type];
  return `${r.isUndo ? 'undo: ' : ''}${a.verb} ${r.total} ${a.noun}${r.dryRun ? ' (dry run)' : ''}`;
}

export function startText(r: Run, usernames: string[]): string {
  const head = `<b>Started:</b> ${esc(runTitle(r))}`;
  if (usernames.length === 0 || usernames.length > 100) return head;
  const list = usernames.map((u) => `@${esc(u)}`).join(', ');
  return list.length > 3400 ? head : `${head}\n\n${list}`;
}

export function liveText(r: Run, current: string, now: number): string {
  const n = processed(r);
  const pct = r.total ? Math.round((n / r.total) * 100) : 0;
  const lines = [
    `<b>${esc(runTitle(r))}</b>`,
    `${progressBar(r.total ? n / r.total : 0)} ${pct}%`,
    `done ${r.done} · failed ${r.failed} · skipped ${r.skipped} · total ${r.total}`,
  ];
  if (current && (r.status === 'running' || r.status === 'paused')) lines.push(`Current: @${esc(current)}`);
  if (r.status === 'running' || r.status === 'paused') lines.push(`ETA: ${etaText(r, now)}`);
  lines.push(`State: ${esc(stateText(r, now))}`);
  return lines.join('\n');
}

const PHASE_NAME = { followers: 'Followers', following: 'Following', engagement: 'Engagement', profiles: 'Deep check' } as const;

/** scan progress, for /status and /live when no run is going */
export function scanText(st: ScanState, now: number): string {
  const lines = ['<b>Scan</b>'];
  for (const p of ['followers', 'following', 'engagement', 'profiles'] as const) {
    const ps = st.phases[p];
    const total = ps.total ?? (p === 'followers' ? st.viewer?.followers : p === 'following' ? st.viewer?.following : undefined);
    const count = total ? `${ps.fetched.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}` : ps.fetched.toLocaleString('en-US');
    const bar = total && ps.status !== 'idle' ? ` ${progressBar(ps.fetched / total, 8)}` : '';
    const label = ps.status === 'idle' ? 'not started' : ps.status === 'error' ? `error${ps.error ? ` (${ps.error})` : ''}` : ps.status;
    lines.push(`${PHASE_NAME[p]}: ${label} · ${count}${bar}`);
  }
  if (st.resumeAt && st.resumeAt > now) lines.push(`Waiting until ${hhmm(st.resumeAt)}`);
  return lines.join('\n');
}

export function summaryText(r: Run): string {
  const took = r.startedAt && r.finishedAt ? `\nDuration: ${fmtDuration(r.finishedAt - r.startedAt)}` : '';
  return (
    `<b>${r.status === 'stopped' ? 'Stopped' : 'Finished'}:</b> ${esc(runTitle(r))}\n` +
    `done ${r.done} · failed ${r.failed} · skipped ${r.skipped} · total ${r.total}${took}`
  );
}
