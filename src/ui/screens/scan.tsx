import { useEffect, useState } from 'preact/hooks';
import type { DeepScope, ScanPhase, ScanPhaseState, ScanRecord } from '../../types';
import { canKeepPrevious, deepCandidates, scanHistory } from '../../scan/scanner';
import { bus } from '../../events';
import { showChecked } from './review';
import { fmtDate, fmtDuration } from '../../util';
import { Bar, Card, Countdown, Num, Sheet } from '../components';
import { Icon } from '../icons';
import { deepDuration, fmtClock } from '../model';
import { accounts, attempt, nowTick, route, scan, scannerLive, scanRunning, settings, svc, toast } from '../state';
import { KeepOpenBanner } from './shared';
import { DeepSpeed } from './speed';

const PHASES: { id: ScanPhase; title: string; desc: string }[] = [
  { id: 'followers', title: 'Followers', desc: 'Everyone who follows you, newest first.' },
  { id: 'following', title: 'Following', desc: 'Everyone you follow.' },
  { id: 'engagement', title: 'Engagement', desc: 'Likes and comments on your recent posts, story viewers and DM threads.' },
  { id: 'profiles', title: 'Deep check', desc: 'Opens the profile of likely ghosts for post count and last post. Slow on purpose.' },
];

const LISTS: ScanPhase[] = ['followers', 'following'];

const SCOPES: { id: DeepScope; title: string; desc: string }[] = [
  { id: 'suspects', title: 'Likely ghosts not checked yet', desc: 'The usual deep check. Accounts checked in the last 14 days are left out.' },
  { id: 'unchecked', title: 'Every account not checked yet', desc: 'Followers and following the deep check has never read, likely ghosts or not.' },
  { id: 'all', title: 'Everyone again', desc: 'Reads every follower and following again, also the ones already checked. Slowest.' },
];

function DeepSheet({ onClose, onStart }: { onClose: () => void; onStart: (scope: DeepScope) => void }) {
  const [scope, setScope] = useState<DeepScope>('unchecked');
  const st = scan.value;
  const eng = st.phases.engagement;
  const ctx = { now: Date.now(), engagementScanned: eng.status === 'done' && eng.fetched > 0, postsChecked: eng.fetched };
  const count = (x: DeepScope) => deepCandidates(accounts.value, x, settings.value.scoring, ctx).length;
  const counts = Object.fromEntries(SCOPES.map((x) => [x.id, count(x.id)])) as Record<DeepScope, number>;
  return (
    <Sheet
      title="Deep check again"
      onClose={onClose}
      footer={
        <>
          <button type="button" class="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" class="btn btn--primary" disabled={!counts[scope]} onClick={() => onStart(scope)}>
            Check {counts[scope].toLocaleString()}
          </button>
        </>
      }
    >
      <div class="choices" role="radiogroup" aria-label="Who to check">
        {SCOPES.map((x) => (
          <button type="button" role="radio" aria-checked={scope === x.id} class="choice" onClick={() => setScope(x.id)}>
            <span class="choice__dot" aria-hidden="true" />
            <span class="choice__text">
              <strong>
                {x.title} <span class="tabnum muted">· {counts[x.id].toLocaleString()}</span>
              </strong>
              <span>{x.desc}</span>
            </span>
          </button>
        ))}
      </div>
      <p class="explain">Accounts you removed or unfollowed, and accounts waiting in a removal run, are skipped. They would only cost requests.</p>
    </Sheet>
  );
}

const WHAT: Record<ScanPhase, string> = { followers: 'Followers', following: 'Following', engagement: 'Engagement', profiles: 'Deep check' };

function PastScans() {
  const [list, setList] = useState<ScanRecord[] | null>(null);
  useEffect(() => {
    const load = () =>
      void scanHistory()
        .then((saved) => {
          // scans from before the history was kept: the last one is still in the scan state
          const p = scan.value.phases;
          if (saved.length || !p.profiles.finishedAt || !p.profiles.fetched) return setList(saved);
          const done = (['followers', 'following', 'engagement', 'profiles'] as const).filter((x) => p[x].status === 'done');
          setList([
            {
              startedAt: Math.min(...done.map((x) => p[x].startedAt ?? p.profiles.startedAt ?? 0)),
              finishedAt: p.profiles.finishedAt,
              phases: done,
              followers: p.followers.status === 'done' ? p.followers.fetched : undefined,
              following: p.following.status === 'done' ? p.following.fetched : undefined,
              postsRead: p.engagement.status === 'done' ? p.engagement.fetched : undefined,
              profilesChecked: p.profiles.fetched,
            },
          ]);
        })
        .catch(() => setList([]));
    load();
    return bus.on('scan:history', load);
  }, []);
  if (!list?.length) return null;
  return (
    <Card title="Past scans">
      <ul class="scanlog">
        {list.slice(0, 20).map((r) => (
          <li>
            <div class="scanlog__main">
              <strong>{fmtDate(r.finishedAt)}</strong>
              <span class="muted"> · {r.phases.length === 4 ? 'Full scan' : r.phases.map((p) => WHAT[p]).join(', ')}</span>
              <div class="scanlog__nums tabnum">
                {r.followers != null && <span><Num n={r.followers} /> followers</span>}
                {r.following != null && <span><Num n={r.following} /> following</span>}
                {r.postsRead != null && <span><Num n={r.postsRead} /> posts read</span>}
                {r.profilesChecked != null && <span><Num n={r.profilesChecked} /> profiles checked</span>}
              </div>
            </div>
            {!!r.profilesChecked && (
              <button
                type="button"
                class="btn btn--sm"
                onClick={() => {
                  showChecked(r.startedAt, r.finishedAt);
                  route.value = 'review';
                }}
              >
                Show in Review
              </button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

const STATUS_TEXT: Record<ScanPhaseState['status'], string> = {
  idle: 'Not started',
  running: 'Scanning',
  paused: 'Paused',
  done: 'Done',
  error: 'Error',
};

function expected(id: ScanPhase): number | undefined {
  const st = scan.value;
  if (id === 'followers') return st.viewer?.followers ?? st.phases.followers.total;
  if (id === 'following') return st.viewer?.following ?? st.phases.following.total;
  if (id === 'profiles') return st.phases.profiles.total ?? (st.profileQueue.length ? st.profileQueue.length + st.phases.profiles.fetched : undefined);
  return st.phases[id].total;
}

function eta(p: ScanPhaseState, total?: number): number | undefined {
  if (p.status !== 'running' || !p.startedAt || !total || p.fetched <= 0 || p.fetched >= total) return undefined;
  if (p.phase === 'profiles') return deepDuration(total - p.fetched, settings.value.pacing);
  const rate = p.fetched / Math.max(1, nowTick.value - p.startedAt);
  return (total - p.fetched) / rate;
}

function Step({ i, id, title, desc }: { i: number; id: ScanPhase; title: string; desc: string }) {
  const p = scan.value.phases[id];
  const total = expected(id);
  const left = eta(p, total);
  const gap = id === 'followers' && p.status === 'done' && total && total > p.fetched ? total - p.fetched : 0;
  const icon = p.status === 'done' ? <Icon name="check" size={16} /> : p.status === 'error' ? <Icon name="alert" size={16} /> : p.status === 'paused' ? <Icon name="pause" size={14} /> : <span>{i + 1}</span>;
  return (
    <li class={`step step--${p.status}`} aria-current={p.status === 'running' ? 'step' : undefined}>
      <span class="step__dot" aria-hidden="true">{icon}</span>
      <div class="step__body">
        <div class="step__head">
          <h3 class="step__title">{title}</h3>
          <span class="step__status">{STATUS_TEXT[p.status]}</span>
        </div>
        <p class="step__desc">{desc}</p>
        {(p.fetched > 0 || total) && (
          <div class="step__progress">
            <span class="tabnum">
              <strong><Num n={p.fetched} /></strong>
              {total ? (
                <>
                  {' '}
                  of <Num n={total} />
                </>
              ) : null}
            </span>
            {left != null && <span class="muted">about {fmtDuration(left)} left</span>}
          </div>
        )}
        {total && p.status !== 'idle' ? <Bar value={p.fetched / total} tone={p.status === 'done' ? 'success' : p.status === 'error' ? 'danger' : 'accent'} /> : null}
        {gap > 0 && (
          <p class="step__note">
            <Num n={gap} /> fewer than your profile shows. Instagram’s count includes deactivated and restricted accounts, so the list is usually a little shorter.
          </p>
        )}
        {p.missed?.length ? (
          <p class="step__note">
            Instagram did not let the app read: {p.missed.join(', ')}. People you only know that way are not protected, so check the list before removing anyone.
          </p>
        ) : null}
        {id === 'profiles' && p.status === 'done' && total === 0 && (
          <p class="step__note">
            Nobody new to check: every likely ghost was already checked. Use Deep check again to check more accounts or read them again.
          </p>
        )}
        {p.error && <p class="step__note step__note--danger">{ERROR_TEXT[p.error] ?? p.error}</p>}
        {p.error && p.errorDetail && <p class="step__note">{p.errorDetail}</p>}
      </div>
    </li>
  );
}

const ERROR_TEXT: Record<string, string> = {
  rate_limit: 'Instagram answered “wait a few minutes”.',
  feedback_required: 'Instagram blocked this request for now.',
  network: 'Could not reach Instagram.',
  login_required: 'You are logged out of Instagram.',
  checkpoint: 'Instagram wants a security check.',
  daily_cap: 'Daily limit reached.',
  not_found: 'Instagram did not find what the app asked for.',
  unavailable: 'Instagram no longer offers this request. Check for an app update.',
  unknown: 'Instagram gave an answer the app does not understand.',
};

function Waiting({ live }: { live: boolean }) {
  const until = scan.value.resumeAt;
  if (!until || until <= nowTick.value) return null;
  const d = new Date(until);
  const daily = until - nowTick.value > 2 * 3600000 || (d.getHours() === 0 && d.getMinutes() === 0);
  return (
    <div class="callout callout--warn" role="status">
      <Icon name={daily ? 'queue' : 'pause'} />
      <div>
        <strong>{daily ? 'Daily limit reached' : 'Cooling down'}</strong>
        <p>
          {daily ? (
            <>
              The deep check stopped for today to stay under Instagram’s radar. It continues at {fmtClock(until)} (in <Countdown until={until} />).
            </>
          ) : (
            <>
              Instagram refused the last request.{' '}
              {live ? (
                <>
                  The scan tries again on its own in <Countdown until={until} />.
                </>
              ) : (
                <>
                  The scan is not running. Press Resume and it continues in <Countdown until={until} />.
                </>
              )}{' '}
              Waiting is safer, but you can try now.
            </>
          )}
        </p>
      </div>
    </div>
  );
}

export function ScanScreen() {
  const st = scan.value;
  // during a cooldown the phase says "paused" while the scan itself is still alive
  const live = nowTick.value > 0 && scannerLive();
  const running = live || scanRunning.value;
  const cooling = !!st.resumeAt && st.resumeAt > nowTick.value && !st.phases.profiles.error?.includes('daily_cap');
  const paused = Object.values(st.phases).some((p) => p.status === 'paused' || p.status === 'error');
  const started = Object.values(st.phases).some((p) => p.status !== 'idle');
  const s = () => svc().scanner;

  const [ask, setAsk] = useState<'' | 'all' | 'lists' | 'deep'>('');
  const canKeep = canKeepPrevious(st);
  const start = (phases?: ScanPhase[], profileScope?: DeepScope) => void attempt('Scan stopped', () => s().start(phases, { profileScope }));

  return (
    <div class="screen">
      <div class="screen__inner">
        <header class="page-head">
          <h1 class="page-title">Scan</h1>
          <p class="page-sub">
            {st.viewer?.username ? (
              <>
                <strong>@{st.viewer.username}</strong>
                {st.viewer.followers != null && <> · <Num n={st.viewer.followers} /> followers</>}
                {st.viewer.following != null && <> · <Num n={st.viewer.following} /> following</>}
              </>
            ) : (
              'Reads your lists slowly, page by page, and keeps everything in this browser.'
            )}
          </p>
          {st.lastFullScanAt && <p class="page-meta">Last full scan {fmtDate(st.lastFullScanAt)}</p>}
        </header>

        {running && <KeepOpenBanner what="scan" />}
        <Waiting live={live} />

        <Card>
          <ol class="steps">
            {PHASES.map((p, i) => (
              <Step i={i} {...p} />
            ))}
          </ol>
          <div class="btn-row">
            {cooling && (
              <button type="button" class="btn btn--primary" onClick={() => void attempt('Scan stopped', () => s().retryNow())}>
                <Icon name="play" size={18} /> Try now
              </button>
            )}
            {running ? (
              <>
                <button type="button" class={cooling ? 'btn' : 'btn btn--primary'} onClick={() => s().pause()}>
                  <Icon name="pause" size={18} /> Pause
                </button>
                <button type="button" class="btn" onClick={() => s().stop()}>
                  <Icon name="stop" size={18} /> Stop
                </button>
              </>
            ) : paused ? (
              <>
                <button type="button" class={cooling ? 'btn' : 'btn btn--primary'} onClick={() => s().resume()}>
                  <Icon name="play" size={18} /> Resume
                </button>
              </>
            ) : (
              <>
                <button type="button" class="btn btn--primary" onClick={() => (started ? setAsk('all') : start())}>
                  <Icon name="play" size={18} /> {started ? 'Scan again' : 'Start full scan'}
                </button>
                <button type="button" class="btn" onClick={() => (started ? setAsk('lists') : start(LISTS))}>
                  {started ? 'Refresh lists' : 'Lists only'}
                </button>
                {accounts.value.length > 0 && (
                  <button type="button" class="btn" onClick={() => setAsk('deep')}>
                    <Icon name="retry" size={18} /> Deep check again
                  </button>
                )}
              </>
            )}
            {canKeep && (
              <button
                type="button"
                class="btn"
                onClick={async () => {
                  if (await attempt('Could not go back', () => s().keepPrevious())) toast('success', 'Back to your previous scan', 'Nothing was lost. You can go on in Review.');
                }}
              >
                <Icon name="undo" size={18} /> Keep previous scan
              </button>
            )}
          </div>
          {canKeep && (
            <p class="step__note">Your earlier scan is still saved and Review works with it. Resume reads the lists again; Keep previous scan calls that off.</p>
          )}
        </Card>

        {ask === 'deep' && (
          <DeepSheet
            onClose={() => setAsk('')}
            onStart={(scope) => {
              setAsk('');
              start(['profiles'], scope);
            }}
          />
        )}

        {ask && ask !== 'deep' && (
          <Sheet
            title={ask === 'all' ? 'Scan everything again?' : 'Read your lists again?'}
            onClose={() => setAsk('')}
            footer={
              <>
                <button type="button" class="btn" onClick={() => setAsk('')}>
                  Cancel
                </button>
                <button
                  type="button"
                  class="btn btn--primary"
                  onClick={() => {
                    setAsk('');
                    start(ask === 'all' ? undefined : LISTS);
                  }}
                >
                  {ask === 'all' ? 'Scan again' : 'Refresh lists'}
                </button>
              </>
            }
          >
            <p>
              {ask === 'all'
                ? 'This reads your followers, following and engagement again, then deep checks likely ghosts that were not checked yet.'
                : 'This reads your followers and following again to find who joined or left.'}{' '}
              Profiles already checked, your keep list and your history stay.
            </p>
          </Sheet>
        )}

        <PastScans />

        <Card title="Deep check speed">
          <DeepSpeed />
        </Card>

        {accounts.value.length > 0 && !running && (
          <Card>
            <div class="inline-cta">
              <p>
                <strong class="tabnum"><Num n={accounts.value.length} /></strong> accounts saved. Review the suggestions when you’re ready.
              </p>
              <button type="button" class="btn" onClick={() => (route.value = 'review')}>
                Review <Icon name="chevron" size={16} />
              </button>
            </div>
          </Card>
        )}

        <p class="fineprint">
          Tip: importing Meta’s “Download your information” export adds the date each person followed you. You can do it in{' '}
          <button type="button" class="link-btn" onClick={() => (route.value = 'settings')}>
            Settings
          </button>
          .
        </p>
      </div>
    </div>
  );
}
