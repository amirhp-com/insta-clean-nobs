import Dexie from 'dexie';
import { useEffect, useState } from 'preact/hooks';
import type { QueueItem, Run } from '../../types';
import { db } from '../../store/db';
import { undoActionFor } from '../../queue/scheduler';
import { buildReportCsv, buildReportHtml, downloadFile } from '../../report/report';
import { fmtDuration } from '../../util';
import { Avatar, Badge, Card, Empty, Num, Segmented, Sheet, SkeletonRows } from '../components';
import { Icon } from '../icons';
import { ACTION_PAST, RUN_TITLE, cap, UNDO, fmtTime } from '../model';
import { attempt, historyRun, loadRuns, route, runs, runsLoaded, svc, toast } from '../state';
import { VirtualList } from '../vlist';
import { RUN_TONE, RunListItem, STATUS_TONE } from './queue';

const ITEM_H = 68;

const stamp = (): string => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');

async function exportReport(kind: 'html' | 'csv', runId?: string): Promise<void> {
  const name = `insta-clean-nobs-${runId ? 'run' : 'all'}-${stamp()}.${kind}`;
  const out = await attempt('Could not build the report', () => (kind === 'html' ? buildReportHtml(runId) : buildReportCsv(runId)));
  if (out == null) return;
  downloadFile(name, out, kind === 'html' ? 'text/html' : 'text/csv');
  toast('success', 'Report saved', name);
}

const canUndo = (run: Run, i: QueueItem): boolean => !run.dryRun && !run.isUndo && i.status === 'done' && !i.undoneBy && !!undoActionFor(i.type);

function ExportButtons({ runId }: { runId?: string }) {
  return (
    <div class="btn-row btn-row--tight">
      <button type="button" class="btn" onClick={() => exportReport('html', runId)}>
        <Icon name="download" size={18} /> HTML report
      </button>
      <button type="button" class="btn" onClick={() => exportReport('csv', runId)}>
        <Icon name="file" size={18} /> CSV
      </button>
    </div>
  );
}

function RunDetail({ run }: { run: Run }) {
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [show, setShow] = useState<'all' | 'done' | 'failed' | 'skipped'>('all');
  const [confirm, setConfirm] = useState<string[] | null>(null);

  const load = () =>
    db.items
      .where('[runId+seq]')
      .between([run.id, Dexie.minKey], [run.id, Dexie.maxKey])
      .toArray()
      .then(setItems)
      .catch(() => setItems([]));
  useEffect(() => {
    void load();
  }, [run.id, run.done, run.failed, run.skipped, run.status]);

  const list = (items ?? []).filter((i) => show === 'all' || i.status === show);
  const undoable = (items ?? []).filter((i) => canUndo(run, i));
  const verified = (items ?? []).filter((i) => i.verified === true).length;
  const notStuck = (items ?? []).filter((i) => i.verified === false).length;
  const cancelled = (items ?? []).filter((i) => i.status === 'cancelled').length;
  const dur = run.startedAt ? (run.finishedAt ?? Date.now()) - run.startedAt : 0;
  const undo = UNDO[run.type];

  const toggle = (id: string) => {
    const next = new Set(sel);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSel(next);
  };

  return (
    <>
      <div class="detail-head">
        <button type="button" class="btn btn--ghost" onClick={() => (historyRun.value = null)}>
          <Icon name="back" size={18} /> All runs
        </button>
      </div>
      <Card>
        <div class="runcard__title">
          <h2>{RUN_TITLE[run.type]}</h2>
          <Badge tone={RUN_TONE[run.status]}>{cap(run.status)}</Badge>
          {run.dryRun && <Badge tone="accent">Dry run</Badge>}
          {run.isUndo && <Badge>Undo</Badge>}
        </div>
        <p class="muted">
          Created {fmtTime(run.createdAt)}
          {dur > 0 && ` · took ${fmtDuration(dur)}`}
        </p>
        <dl class="stats4">
          <div>
            <dt>Done</dt>
            <dd class="tabnum"><Num n={run.done} /></dd>
          </div>
          <div>
            <dt>Failed</dt>
            <dd class={run.failed ? 'tabnum is-danger' : 'tabnum'}><Num n={run.failed} /></dd>
          </div>
          <div>
            <dt>Skipped</dt>
            <dd class="tabnum"><Num n={run.skipped + cancelled} /></dd>
          </div>
          <div>
            <dt>Verified</dt>
            <dd class="tabnum"><Num n={verified} /></dd>
          </div>
        </dl>
        {notStuck > 0 && (
          <p class="note note--warn">
            <Icon name="alert" size={16} />
            <Num n={notStuck} /> {notStuck === 1 ? 'action' : 'actions'} did not stick when checked again. Instagram may be quietly limiting your account; give it a day before the next
            run.
          </p>
        )}
        {!run.dryRun && (run.skipped > 0 || run.failed > 0) && (
          <div class="btn-row btn-row--tight">
            <button
              type="button"
              class="btn"
              onClick={async () => {
                const n = await attempt('Could not retry', () => svc().scheduler.retryFailed(run.id, { skipped: true }));
                if (n == null) return;
                if (!n) toast('info', 'Nothing to retry', 'The skipped ones were handled by another run.');
                else {
                  toast('success', `${n.toLocaleString()} queued again`, 'They run at your speed settings. Follow them in Queue.');
                  await loadRuns().catch(() => {});
                }
              }}
            >
              <Icon name="retry" size={18} /> Retry skipped and failed
            </button>
          </div>
        )}
        <ExportButtons runId={run.id} />
      </Card>

      <div class="hist-list">
        <div class="listbar">
          <Segmented
            label="Show"
            value={show}
            onChange={setShow}
            options={[
              { value: 'all', label: 'All' },
              { value: 'done', label: 'Done' },
              { value: 'failed', label: 'Failed' },
              { value: 'skipped', label: 'Skipped' },
            ]}
          />
          <span class="listbar__actions">
            {undoable.length > 0 && sel.size < undoable.length && (
              <button type="button" class="link-btn" onClick={() => setSel(new Set(undoable.map((i) => i.id)))}>
                Select all {undoable.length.toLocaleString()}
              </button>
            )}
            {sel.size > 0 && (
              <button type="button" class="link-btn" onClick={() => setSel(new Set())}>
                Clear
              </button>
            )}
          </span>
        </div>
        {items == null ? (
          <SkeletonRows count={5} height={ITEM_H} />
        ) : !list.length ? (
          <Empty icon="history" title="No items">
            {show === 'all' ? 'This run has no items.' : `No ${show} items in this run.`}
          </Empty>
        ) : (
          <VirtualList
            items={list}
            rowHeight={ITEM_H}
            label="Run items"
            getKey={(i) => i.id}
            resetKey={show}
            padEnd={sel.size ? 120 : 16}
            render={(i) => {
              const ok = canUndo(run, i);
              const checked = sel.has(i.id);
              return (
                <div class={checked ? 'irow is-checked' : 'irow'}>
                  <button
                    type="button"
                    role="checkbox"
                    class="check"
                    aria-checked={checked}
                    aria-disabled={!ok}
                    aria-label={ok ? `Select @${i.username}` : `@${i.username} can’t be undone`}
                    onClick={() => ok && toggle(i.id)}
                  >
                    <span class="check__box">{checked && <Icon name="check" size={14} />}</span>
                  </button>
                  <Avatar url={i.picUrl} username={i.username} size={36} />
                  <div class="irow__main">
                    <a class="uname" href={`https://www.instagram.com/${encodeURIComponent(i.username)}/`} target="_blank" rel="noopener noreferrer">
                      @{i.username}
                    </a>
                    <span class="irow__meta">
                      {ACTION_PAST[i.type]} · {fmtTime(i.doneAt)}
                      {i.verified === false && ' · did not stick'}
                      {i.undoneBy && ' · undone'}
                      {i.error && <span class={i.status === 'failed' ? 'logline__err' : ''}> · {i.error}</span>}
                    </span>
                  </div>
                  <Badge tone={STATUS_TONE[i.status]}>{cap(i.status)}</Badge>
                  {ok && (
                    <button type="button" class="btn btn--sm" onClick={() => setConfirm([i.id])}>
                      {undo.label}
                    </button>
                  )}
                </div>
              );
            }}
          />
        )}
      </div>

      {sel.size > 0 && (
        <div class="actionbar" role="region" aria-label="Selected items">
          <div class="actionbar__info">
            <strong class="tabnum">{sel.size.toLocaleString()}</strong> selected
          </div>
          <div class="actionbar__btns">
            <button type="button" class="btn btn--primary" onClick={() => setConfirm([...sel])}>
              <Icon name="undo" size={18} /> {undo.label}
            </button>
          </div>
        </div>
      )}

      {confirm && (
        <Sheet
          title={`${undo.label}: ${confirm.length.toLocaleString()} ${confirm.length === 1 ? 'account' : 'accounts'}?`}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <button type="button" class="btn" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button
                type="button"
                class="btn btn--primary"
                onClick={async () => {
                  const ids = confirm;
                  setConfirm(null);
                  const r = await attempt('Could not queue the undo', () => svc().scheduler.undo(ids));
                  if (!r) return;
                  setSel(new Set());
                  toast('success', `Queued ${ids.length.toLocaleString()} to undo`, 'It runs at the same slow pace.');
                  await loadRuns().catch(() => {});
                  route.value = 'queue';
                }}
              >
                {undo.label}
              </button>
            </>
          }
        >
          <p class="note">
            <Icon name="info" size={16} />
            {undo.note}
          </p>
          <p class="muted">Undo runs as a new run at the same slow pace, so it counts toward today’s limit.</p>
        </Sheet>
      )}
    </>
  );
}

export function HistoryScreen() {
  const id = historyRun.value;
  const run = id ? runs.value.find((r) => r.id === id) : undefined;
  return (
    <div class={run ? 'screen screen--fill' : 'screen'}>
      <div class="screen__inner">
        {!run && (
          <header class="page-head">
            <h1 class="page-title">History</h1>
            <p class="page-sub">Every run, what it did, and a way back.</p>
          </header>
        )}
        {!runsLoaded.value ? (
          <SkeletonRows count={4} />
        ) : run ? (
          <RunDetail run={run} />
        ) : runs.value.length ? (
          <>
            <Card
              title="Runs"
              actions={
                <span class="btn-row btn-row--tight">
                  <button
                    type="button"
                    class="btn btn--sm"
                    onClick={async () => {
                      const n = await attempt('Could not retry', () => svc().scheduler.retrySkippedEverywhere());
                      if (n == null) return;
                      if (!n) toast('info', 'Nothing to retry', 'Every skipped item was handled by another run.');
                      else {
                        toast('success', `${n.toLocaleString()} skipped ${n === 1 ? 'item' : 'items'} queued again`, 'Follow them in Queue.');
                        await loadRuns().catch(() => {});
                      }
                    }}
                  >
                    <Icon name="retry" size={16} /> Retry all skipped
                  </button>
                  <ExportButtons />
                </span>
              }
            >
              <ul class="runlist">
                {runs.value.map((r) => (
                  <RunListItem key={r.id} run={r} onOpen={() => (historyRun.value = r.id)} />
                ))}
              </ul>
            </Card>
          </>
        ) : (
          <Card>
            <Empty icon="history" title="No runs yet">
              Finished and stopped runs are listed here with a report and undo.
            </Empty>
          </Card>
        )}
      </div>
    </div>
  );
}
