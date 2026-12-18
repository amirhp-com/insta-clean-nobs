import { actionLabel, esc, undoLabel } from '../notify/format';
import { db, getScanState } from '../store/db';
import type { JournalExport, QueueItem, Run } from '../types';
import { fmtDuration } from '../util';

interface Loaded {
  runs: Run[];
  items: QueueItem[];
}

async function load(runId?: string): Promise<Loaded> {
  const runs = runId
    ? ([await db.runs.get(runId)].filter(Boolean) as Run[])
    : (await db.runs.orderBy('createdAt').toArray());
  const items: QueueItem[] = [];
  for (const r of runs) {
    items.push(...(await db.items.where('runId').equals(r.id).sortBy('seq')));
  }
  return { runs, items };
}

const pad = (n: number): string => String(n).padStart(2, '0');
const fmtTime = (ms?: number): string => {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fmtDay = (ms?: number): string => (ms ? fmtTime(ms).slice(0, 10) : '');

const safeUrl = (u?: string): string => (u && /^https?:\/\//i.test(u) ? u : '');
const initials = (name: string): string => (name.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2) || '?').toUpperCase();

function undoCell(it: QueueItem, run?: Run): string {
  if (run?.dryRun) return '<span class="muted">Dry run, nothing was changed</span>';
  if (it.undoOf) return '<span class="muted">This was an undo</span>';
  if (it.undoneBy) return '<span class="muted">Already undone</span>';
  if (it.status !== 'done') return '<span class="muted">-</span>';
  return `<span class="undo">${esc(undoLabel(it.type))}</span><small>In the app: Journal, then Undo</small>`;
}

const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--ink:#0f1115;--mute:#6b7280;--line:#e5e7eb;--coral:#ff6a55;--violet:#8b5cf6;--ok:#16a34a;--bad:#dc2626;--warn:#d97706}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--ink:#f3f4f6;--mute:#9ca3af;--line:#262a33}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
header{background:linear-gradient(120deg,var(--coral),var(--violet));color:#fff;padding:28px 20px}
header .in,main{max-width:1100px;margin:0 auto}
header h1{margin:0 0 4px;font-size:22px}
header p{margin:0;opacity:.92}
.badge{display:inline-block;margin-left:8px;padding:2px 10px;border-radius:99px;background:rgba(255,255,255,.25);font-size:12px;font-weight:600;vertical-align:middle}
main{padding:20px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-bottom:20px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px}
.card b{display:block;font-size:24px}
.card span{color:var(--mute);font-size:13px}
.tools{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:12px}
.tools input,.tools select{font:inherit;padding:8px 12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)}
.tools input{flex:1;min-width:180px}
.wrap{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:14px}
table{border-collapse:collapse;width:100%;min-width:760px}
th,td{padding:10px 14px;text-align:left;border-bottom:1px solid var(--line);vertical-align:middle}
th{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--mute)}
tr:last-child td{border-bottom:0}
.u{display:flex;align-items:center;gap:10px}
.av{position:relative;width:36px;height:36px;border-radius:50%;flex:none;overflow:hidden;background:linear-gradient(135deg,var(--coral),var(--violet));color:#fff;display:grid;place-items:center;font-size:13px;font-weight:700}
.av img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
a{color:inherit;font-weight:600;text-decoration:none}
a:hover{text-decoration:underline}
.st{font-weight:600}
.st.done{color:var(--ok)}.st.failed{color:var(--bad)}.st.skipped,.st.cancelled{color:var(--warn)}
.muted{color:var(--mute)}
.undo{display:block;font-weight:600}
small{display:block;color:var(--mute);font-size:12px}
.err{color:var(--bad);font-size:13px;max-width:260px}
.empty{padding:30px;text-align:center;color:var(--mute)}
footer{max-width:1100px;margin:0 auto;padding:0 20px 30px;color:var(--mute);font-size:12px}
@media (max-width:600px){header{padding:20px 14px}main{padding:14px}}
`;

const SCRIPT = `
(function(){
  var q=document.getElementById('q'),s=document.getElementById('s'),rows=[].slice.call(document.querySelectorAll('tbody tr[data-st]')),n=document.getElementById('n');
  function f(){var t=q.value.trim().toLowerCase(),st=s.value,c=0;rows.forEach(function(r){var ok=(!st||r.dataset.st===st)&&(!t||r.dataset.u.indexOf(t)>-1);r.hidden=!ok;if(ok)c++});n.textContent=c+' shown'}
  q.addEventListener('input',f);s.addEventListener('change',f);f();
})();
`;

/** Self-contained HTML report of one run (or all runs when runId is undefined). */
export async function buildReportHtml(runId?: string): Promise<string> {
  const { runs, items } = await load(runId);
  const viewer = (await getScanState()).viewer?.username;
  const byRun = new Map(runs.map((r) => [r.id, r]));
  const count = (s: QueueItem['status']): number => items.filter((i) => i.status === s).length;
  const verified = items.filter((i) => i.verified === true).length;
  const t = Date.now();
  const duration = runs.reduce((sum, r) => (r.startedAt ? sum + ((r.finishedAt ?? t) - r.startedAt) : sum), 0);
  const first = Math.min(...runs.map((r) => r.startedAt ?? r.createdAt));
  const last = Math.max(...runs.map((r) => r.finishedAt ?? r.startedAt ?? r.createdAt));
  const range = runs.length ? (fmtDay(first) === fmtDay(last) ? fmtDay(first) : `${fmtDay(first)} to ${fmtDay(last)}`) : 'no runs';
  const dry = runs.length > 0 && runs.every((r) => r.dryRun);
  const someDry = runs.some((r) => r.dryRun);
  const multi = runs.length > 1;

  const cards: [string, string | number][] = [
    ['Total', items.length],
    ['Done', count('done')],
    ['Failed', count('failed')],
    ['Skipped', count('skipped')],
    ['Verified', verified],
    ['Duration', duration ? fmtDuration(duration) : '-'],
  ];

  const body = items
    .map((it) => {
      const run = byRun.get(it.runId);
      const pic = safeUrl(it.picUrl);
      const avatar =
        `<span class="av">${esc(initials(it.username))}` +
        (pic ? `<img src="${esc(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : '') +
        '</span>';
      const verifiedNote = it.verified === true ? '<small>verified</small>' : it.verified === false ? '<small>did not stick</small>' : '';
      return (
        `<tr data-st="${esc(it.status)}" data-u="${esc(it.username.toLowerCase())}">` +
        `<td><div class="u">${avatar}<a href="https://www.instagram.com/${encodeURIComponent(it.username)}/" target="_blank" rel="noopener noreferrer">@${esc(it.username)}</a></div></td>` +
        `<td>${esc(actionLabel(it.type))}${multi && run ? `<small>${esc(fmtDay(run.createdAt))}</small>` : ''}</td>` +
        `<td><span class="st ${esc(it.status)}">${esc(it.status)}</span>${verifiedNote}</td>` +
        `<td>${esc(fmtTime(it.doneAt))}</td>` +
        `<td class="err">${esc(it.error ?? '')}</td>` +
        `<td>${undoCell(it, run)}</td></tr>`
      );
    })
    .join('');

  const statuses = [...new Set(items.map((i) => i.status))];
  const data: JournalExport = { app: 'insta-clean-nobs', version: 1, exportedAt: t, viewer, runs, items };
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Insta Clean NoBS report${viewer ? ` - @${esc(viewer)}` : ''}</title>
<style>${CSS}</style>
</head>
<body>
<header><div class="in">
<h1>Insta Clean NoBS${dry ? '<span class="badge">DRY RUN</span>' : someDry ? '<span class="badge">includes dry runs</span>' : ''}</h1>
<p>${viewer ? `@${esc(viewer)} · ` : ''}${esc(range)}${multi ? ` · ${runs.length} runs` : ''}</p>
</div></header>
<main>
<section class="cards">${cards.map(([k, v]) => `<div class="card"><b>${esc(String(v))}</b><span>${k}</span></div>`).join('')}</section>
<div class="tools">
<input id="q" type="search" placeholder="Search username" aria-label="Search username">
<select id="s" aria-label="Filter by status"><option value="">All statuses</option>${statuses.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}</select>
<span id="n" class="muted" style="align-self:center"></span>
</div>
<div class="wrap"><table>
<thead><tr><th>Account</th><th>Action</th><th>Status</th><th>Time</th><th>Error</th><th>Undo</th></tr></thead>
<tbody>${body || ''}</tbody>
</table>${items.length ? '' : '<div class="empty">Nothing in this report.</div>'}</div>
</main>
<footer>This file is a record only. To undo an action, open Insta Clean NoBS on instagram.com and use the Journal. Profile pictures come from Instagram and may stop loading after a while.</footer>
<script type="application/json" id="icn-data">${json}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

const csvCell = (v: unknown): string => {
  let s = v === undefined || v === null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function buildReportCsv(runId?: string): Promise<string> {
  const { runs, items } = await load(runId);
  const byRun = new Map(runs.map((r) => [r.id, r]));
  const head = ['run_id', 'user_id', 'username', 'action', 'status', 'dry_run', 'done_at', 'attempts', 'verified', 'error', 'undo_of'];
  const rows = items.map((it) =>
    [
      it.runId,
      it.userId,
      it.username,
      it.type,
      it.status,
      byRun.get(it.runId)?.dryRun ? 'yes' : 'no',
      it.doneAt ? new Date(it.doneAt).toISOString() : '',
      it.attempts,
      it.verified === undefined ? '' : it.verified ? 'yes' : 'no',
      it.error ?? '',
      it.undoOf ?? '',
    ]
      .map(csvCell)
      .join(','),
  );
  return '\uFEFF' + [head.join(','), ...rows].join('\r\n') + '\r\n';
}

export function downloadFile(name: string, content: string | Blob, mime = 'text/plain'): void {
  const blob = typeof content === 'string' ? new Blob([content], { type: mime }) : content;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
