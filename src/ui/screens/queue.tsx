import { useEffect, useState } from 'preact/hooks';
import type { QueueItem, Run } from '../../types';
import { db } from '../../store/db';
import { estimateDuration } from '../../queue/scheduler';
import { fmtCount, fmtDuration } from '../../util';
import { Avatar, Badge, Card, Empty, Num, ProgressRing, Sheet, SkeletonRows } from '../components';
import { Icon } from '../icons';
import { ACTION_PAST, RUN_TITLE, cap, fmtTime, roughDuration, runState, type Tone } from '../model';
import { activeRun, attempt, historyRun, liveLog, nowTick, route, runs, runsLoaded, settings, svc, toast } from '../state';
import { KeepOpenBanner } from './shared';
import { ActionSpeed } from './speed';

export const STATUS_TONE: Record<QueueItem['status'], Tone> = {
  pending: 'neutral',
  running: 'accent',
  done: 'success',
  failed: 'danger',
  skipped: 'warn',
  cancelled: 'neutral',
};

export const RUN_TONE: Record<Run['status'], Tone> = {
  queued: 'neutral',
  running: 'accent',
  paused: 'warn',
  stopped: 'neutral',
  done: 'success',
};

function useRecent(run: Run): QueueItem[] {
  const [fromDb, setFromDb] = useState<QueueItem[]>([]);
  const handled = run.done + run.failed + run.skipped;
  useEffect(() => {
    let live = true;
    db.items
      .where('runId')
      .equals(run.id)
      .filter((i) => i.status !== 'pending')
      .toArray()
      .then((list) => {
        if (!live) return;
        list.sort((a, b) => (b.doneAt ?? Infinity) - (a.doneAt ?? Infinity) || b.seq - a.seq);
        setFromDb(list.slice(0, 25));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [run.id, Math.floor(handled / 5)]);
  const fromBus = liveLog.value.filter((i) => i.runId === run.id);
  const seen = new Set(fromBus.map((i) => i.id));
  return [...fromBus, ...fromDb.filter((i) => !seen.has(i.id))].slice(0, 25);
}

function useEta(run: Run): number | null {
  const left = Math.max(0, run.total - run.done - run.failed - run.skipped);
  const [ms, setMs] = useState<number | null>(null);
  const { pacing } = settings.value;
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => estimateDuration(left, run.type))
      .catch(() => roughDuration(left, pacing, run.type))
      .then((v) => live && setMs(v));
    return () => {
      live = false;
    };
  }, [left, run.type, pacing]);
  return ms;
}

export function ItemLine({ item }: { item: QueueItem }) {
  return (
    <li class="logline">
      <Avatar url={item.picUrl} username={item.username} size={32} />
      <div class="logline__main">
        <span class="logline__user">@{item.username}</span>
        <span class="logline__meta">
          {ACTION_PAST[item.type]} · {fmtTime(item.doneAt)}
          {item.error && <span class={item.status === 'failed' ? 'logline__err' : ''}> · {item.error}</span>}
        </span>
      </div>
      <Badge tone={STATUS_TONE[item.status]}>{cap(item.status)}</Badge>
    </li>
  );
}

function CurrentRun({ run }: { run: Run }) {
  const [confirmStop, setConfirmStop] = useState(false);
  const recent = useRecent(run);
  const eta = useEta(run);
  const handled = run.done + run.failed + run.skipped;
  const state = runState(run, nowTick.value);
  const current = recent.find((i) => i.status === 'running');
  const sch = () => svc().scheduler;

  return (
    <>
      {run.status === 'running' && !run.dryRun && <KeepOpenBanner what="run" />}
      <Card>
        <div class="runcard">
          <ProgressRing value={run.total ? handled / run.total : 0} tone={state.tone} label={`${handled} of ${run.total} handled`}>
            <strong class="tabnum">{run.total ? Math.round((handled / run.total) * 100) : 0}%</strong>
            <span class="tabnum muted">
              <Num n={handled} />/<Num n={run.total} />
            </span>
          </ProgressRing>
          <div class="runcard__info">
            <div class="runcard__title">
              <h2>{RUN_TITLE[run.type]}</h2>
              {run.dryRun && <Badge tone="accent">Dry run</Badge>}
              {run.isUndo && <Badge>Undo</Badge>}
            </div>
            <p class={`state state--${state.tone}`} role="status">
              <span class="state__dot" aria-hidden="true" />
              <span>
                {state.text}
                {state.detail && <span class="state__detail">{state.detail}</span>}
              </span>
            </p>
            {current && (
              <p class="runcard__now">
                Now: <strong>@{current.username}</strong>
              </p>
            )}
            <p class="muted">{eta != null && handled < run.total ? `About ${fmtDuration(eta)} left` : ' '}</p>
          </div>
        </div>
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
            <dd class="tabnum"><Num n={run.skipped} /></dd>
          </div>
          <div>
            <dt>Total</dt>
            <dd class="tabnum"><Num n={run.total} /></dd>
          </div>
        </dl>
        <div class="btn-row">
          {run.status === 'running' ? (
            <button type="button" class="btn btn--primary" onClick={() => attempt('Could not pause', () => sch().pause('by you'))}>
              <Icon name="pause" size={18} /> Pause
            </button>
          ) : (
            <button type="button" class="btn btn--primary" onClick={() => attempt('Could not resume', () => sch().resume())}>
              <Icon name="play" size={18} /> Resume
            </button>
          )}
          <button type="button" class="btn" onClick={() => setConfirmStop(true)}>
            <Icon name="stop" size={18} /> Stop
          </button>
          {run.skipped > 0 && (
            <button
              type="button"
              class="btn"
              onClick={async () => {
                const n = await attempt('Could not retry', () => sch().retryFailed(run.id, { skipped: true }));
                if (n != null) toast('info', n ? `${n} skipped ${n === 1 ? 'item' : 'items'} queued again` : 'Nothing to retry', n ? undefined : 'The skipped ones were handled by another run.');
              }}
            >
              <Icon name="retry" size={18} /> Retry skipped
            </button>
          )}
          {run.failed > 0 && (
            <button
              type="button"
              class="btn"
              onClick={async () => {
                const n = await attempt('Could not retry', () => sch().retryFailed(run.id));
                if (n != null) toast('info', `${n} failed ${n === 1 ? 'item' : 'items'} queued again`);
              }}
            >
              <Icon name="retry" size={18} /> Retry failed
            </button>
          )}
        </div>
      </Card>

      <Card title="Speed">
        <ActionSpeed type={run.type} />
      </Card>

      <Card title="Live log">
        {recent.length ? (
          <ul class="log" aria-live="polite">
            {recent.map((i) => (
              <ItemLine key={i.id} item={i} />
            ))}
          </ul>
        ) : (
          <p class="muted pad">The first action shows up here once it’s done.</p>
        )}
      </Card>

      {confirmStop && (
        <Sheet
          title="Stop this run?"
          onClose={() => setConfirmStop(false)}
          footer={
            <>
              <button type="button" class="btn" onClick={() => setConfirmStop(false)}>
                Keep running
              </button>
              <button
                type="button"
                class="btn btn--danger"
                onClick={async () => {
                  setConfirmStop(false);
                  await attempt('Could not stop', () => sch().stop());
                }}
              >
                Stop run
              </button>
            </>
          }
        >
          <p>
            The <Num n={Math.max(0, run.total - handled)} /> accounts still waiting are cancelled. Finished actions stay done, and you can undo them from
            History.
          </p>
        </Sheet>
      )}
    </>
  );
}

export function RunListItem({ run, onOpen }: { run: Run; onOpen: () => void }) {
  return (
    <li>
      <button type="button" class="runitem" onClick={onOpen}>
        <span class="runitem__main">
          <span class="runitem__title">
            {RUN_TITLE[run.type]}
            {run.dryRun && <Badge tone="accent">Dry run</Badge>}
            {run.isUndo && <Badge>Undo</Badge>}
          </span>
          <span class="runitem__meta tabnum">
            {fmtTime(run.createdAt)} · <Num n={run.done} plain /> of <Num n={run.total} plain /> done
            {run.failed ? ` · ${fmtCount(run.failed)} failed` : ''}
          </span>
        </span>
        <Badge tone={RUN_TONE[run.status]}>{cap(run.status)}</Badge>
        <Icon name="chevron" size={18} class="muted" />
      </button>
    </li>
  );
}

export function QueueScreen() {
  const run = activeRun.value;
  const others = runs.value.filter((r) => r.id !== run?.id);
  return (
    <div class="screen">
      <div class="screen__inner">
        <header class="page-head">
          <h1 class="page-title">Queue</h1>
          <p class="page-sub">One action at a time, with random gaps, breaks and a daily cap.</p>
        </header>
        {!runsLoaded.value ? (
          <SkeletonRows count={3} />
        ) : run ? (
          <CurrentRun run={run} />
        ) : (
          <Card>
            <Empty
              icon="queue"
              title="Nothing running"
              action={
                <button type="button" class="btn btn--primary" onClick={() => (route.value = 'review')}>
                  Pick accounts
                </button>
              }
            >
              Select accounts in Review and choose an action. The run shows up here.
            </Empty>
          </Card>
        )}
        {others.length > 0 && (
          <Card title="Other runs">
            <ul class="runlist">
              {others.slice(0, 20).map((r) => (
                <RunListItem
                  key={r.id}
                  run={r}
                  onOpen={() => {
                    historyRun.value = r.id;
                    route.value = 'history';
                  }}
                />
              ))}
            </ul>
          </Card>
        )}
      </div>
    </div>
  );
}
