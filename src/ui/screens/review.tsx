import { computed, signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Account, ProtectReason, ScoreResult } from '../../types';
import { fmtDuration } from '../../util';
import { estimateDuration } from '../../queue/scheduler';
import { Avatar, Badge, Empty, Num, ScoreMeter, Segmented, Sheet, SkeletonRows, Toggle } from '../components';
import { Icon } from '../icons';
import {
  ACTIONS,
  EMPTY_FILTERS,
  SORTS,
  TABS,
  appliesTo,
  filterAccounts,
  fmtMonth,
  isGone,
  isProtected,
  profileStats,
  roughDuration,
  scoreOf,
  tabCounts,
  type Filters,
  type Group,
  type GroupId,
  type NumFilterKey,
  FLAG_FILTERS,
  ENGAGE_FILTERS,
  GROUPS,
  activeFilterLabels,
  groupAccounts,
  type MainAction,
  type SortId,
  type TabId,
} from '../model';
import { accounts, accountsLoaded, attempt, loadRuns, patchAccount, route, scores, settings, svc, toast } from '../state';
import { VirtualList } from '../vlist';
import { ActionSpeed } from './speed';

/** same breakpoint as `.arow` in styles.css: wide rows put the numbers in columns, narrow ones stack them */
const WIDE = '(min-width: 760px)';
const ROW_H = { wide: 120, narrow: 178 };

function useRowHeight(): number {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const m = matchMedia(WIDE);
    const on = () => setWide(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide ? ROW_H.wide : ROW_H.narrow;
}

const tab = signal<TabId>('ghosts');
const text = signal('');
const filters = signal<Filters>(EMPTY_FILTERS);

const sort = signal<SortId>('score');

/** filters and grouping survive a reload */
const SAVED = 'icn:review';
const saved = ((): { filters?: Partial<Filters>; group?: GroupId; view?: string } => {
  try {
    return JSON.parse(localStorage.getItem(SAVED) ?? '{}');
  } catch {
    return {};
  }
})();
const remember = () => {
  try {
    localStorage.setItem(SAVED, JSON.stringify({ filters: { ...filters.value, checked: 'any', checkedFrom: null, checkedTo: null }, group: group.value, view: view.value }));
  } catch {
    // private mode: just not remembered
  }
};
const group = signal<GroupId>(GROUPS.some((g) => g.id === saved.group) ? saved.group! : 'none');
const closed = signal<Set<string>>(new Set());
const setFilters = (f: Filters) => {
  filters.value = f;
  remember();
};
const setGroup = (g: GroupId) => {
  group.value = g;
  closed.value = new Set();
  remember();
};
const toggleGroup = (key: string) => {
  const next = new Set(closed.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  closed.value = next;
};
export const selected = signal<Set<string>>(new Set());

const counts = computed(() => tabCounts(accounts.value, scores.value));
const filtered = computed(() =>
  filterAccounts(accounts.value, scores.value, {
    tab: tab.value,
    text: text.value,
    filters: filters.value,
    sort: sort.value,
    selected: filters.value.checked === 'any' ? new Set() : selected.value,
  }),
);
filters.value = { ...EMPTY_FILTERS, ...(saved.filters ?? {}), checked: 'any' };

/** jump here from a past scan: everyone its deep check read, in every list */
export function showChecked(from: number, to: number): void {
  tab.value = 'all';
  text.value = '';
  setFilters({ ...EMPTY_FILTERS, checkedFrom: from, checkedTo: to });
}

const groups = computed(() => groupAccounts(filtered.value, scores.value, group.value));
/** list rows, or profile cards several to a row */
const view = signal<'list' | 'cards'>(saved.view === 'cards' ? 'cards' : 'list');
const cols = signal(3);
const setView = (v: 'list' | 'cards') => {
  view.value = v;
  remember();
};

const rowsOf = (items: Account[], key: string): Item[] => {
  if (view.value === 'list') return items.map((a, i) => ({ t: 'acc', a, alt: i % 2 === 1 }));
  const out: Item[] = [];
  const n = Math.max(1, cols.value);
  for (let i = 0; i < items.length; i += n) out.push({ t: 'cards', key: `${key}:${i}`, items: items.slice(i, i + n) });
  return out;
};

const rows = computed<Item[]>(() => {
  if (group.value === 'none') return rowsOf(filtered.value, 'all');
  const out: Item[] = [];
  for (const g of groups.value) {
    const open = !closed.value.has(g.key);
    out.push({ t: 'head', g, open });
    if (open) out.push(...rowsOf(g.items, g.key));
  }
  return out;
});

const selectable = computed(() => {
  const s = scores.value;
  return filtered.value.filter((a) => !isProtected(a, scoreOf(s, a.id)));
});

const setSel = (next: Set<string>) => (selected.value = next);
const toggleSel = (id: string) => {
  const next = new Set(selected.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  setSel(next);
};

const PROTECT_LABEL: Record<ProtectReason, string> = {
  mutual: 'Mutual',
  verified: 'Verified',
  engaged: 'Engaged',
  dm: 'DM',
  kept: 'Kept',
};


const PROTECT_HINT: Record<ProtectReason, string> = {
  mutual: 'You follow each other',
  verified: 'Verified account',
  engaged: 'Liked, commented on or viewed your posts or story',
  dm: 'You have a DM thread with them',
  kept: 'On your keep list',
};

function Protections({ a, r, checked, onToggle }: { a: Account; r: ScoreResult; checked: boolean; onToggle: (id: string) => void }) {
  if (!r.protections.length) return null;
  return (
    <>
      {r.protections.map((p) => (
        <span class={a.overrideProtection ? 'pbadge is-off' : 'pbadge'} title={`Protected: ${PROTECT_HINT[p]}`}>
          <Icon name="shield" size={11} />
          {PROTECT_LABEL[p]}
        </span>
      ))}
      <button
        type="button"
        class="link-btn"
        aria-label={a.overrideProtection ? `Protect @${a.username} again` : `Override protection for @${a.username}`}
        onClick={() => {
          const on = !a.overrideProtection;
          if (!on && checked) onToggle(a.id);
          void patchAccount(a.id, { overrideProtection: on });
        }}
      >
        {a.overrideProtection ? 'Protect' : 'Override'}
      </button>
    </>
  );
}

const FOLLOWING_TABS: TabId[] = ['notBack', 'following', 'kept'];

function Interactions({ a }: { a: Account }) {
  const e = a.engagement;
  const items = [
    { on: e.likes > 0, icon: 'heart' as const, text: e.likes ? `Liked ${e.likes} of your posts` : 'No likes' },
    { on: e.comments > 0, icon: 'comment' as const, text: e.comments ? `Commented ${e.comments} times` : 'No comments' },
    { on: e.storyViews > 0, icon: 'eye' as const, text: e.storyViews ? 'Viewed your story' : 'No story views' },
    { on: e.dmThread, icon: 'dm' as const, text: e.dmThread ? 'You have a DM thread' : 'No DMs' },
  ];
  const label = items.filter((i) => i.on).map((i) => i.text).join(', ') || 'No interactions found';
  return (
    <span class="inter" role="img" aria-label={label}>
      {items.map((i) => (
        <span class={i.on ? 'inter__i on' : 'inter__i'} title={i.text}>
          <Icon name={i.icon} size={14} filled={i.on && i.icon === 'heart'} />
        </span>
      ))}
    </span>
  );
}

function since(a: Account, t: TabId): string {
  if (FOLLOWING_TABS.includes(t)) {
    if (a.iFollowedAt) return `You followed ${fmtMonth(a.iFollowedAt)}`;
    if (a.followingIndex != null) return `#${a.followingIndex + 1} newest followed`;
    return '';
  }
  if (a.followedMeAt) return `Follower since ${fmtMonth(a.followedMeAt)}`;
  if (a.followerIndex != null) return `#${a.followerIndex + 1} newest`;
  return '';
}

/** reasons the number columns already show */
const IN_STATS = new Set(['no_posts', 'few_posts', 'lopsided', 'stale', 'gone']);

function Stats({ a }: { a: Account }) {
  const list = profileStats(a);
  if (!list)
    return (
      <div class="arow__stats arow__stats--none">{isGone(a) ? 'Account gone or deactivated' : a.isPrivate ? 'Private · not checked yet' : 'Not checked yet'}</div>
    );
  return (
    <dl class="arow__stats">
      {list.map((x) => (
        <div class={x.bad ? 'stat is-bad' : 'stat'} title={x.title}>
          <dt>{x.label}</dt>
          <dd class="tabnum">{x.count != null ? <Num key={a.id} n={x.count} inRow /> : x.value}</dd>
        </div>
      ))}
    </dl>
  );
}

interface RowProps {
  a: Account;
  r: ScoreResult;
  t: TabId;
  checked: boolean;
  threshold: number;
  onToggle: (id: string) => void;
  /** every second row gets the stripe */
  alt?: boolean;
}

export function ReviewRow({ a, r, t, checked, threshold, onToggle, alt }: RowProps) {
  const prot = isProtected(a, r);
  const sub = since(a, t);
  const rel = FOLLOWING_TABS.includes(t) ? (a.followsMe ? 'Follows you' : '') : a.iFollow ? 'You follow' : '';
  const signs = r.reasons.filter((x) => x.weight > 0);
  const chips = signs.filter((x) => !IN_STATS.has(x.code));
  const href = `https://www.instagram.com/${encodeURIComponent(a.username)}/`;
  const cls = ['arow', alt && 'is-alt', checked && 'is-checked', prot && 'is-locked'].filter(Boolean).join(' ');
  return (
    <div
      class={cls}
      onClick={(e) => {
        // links and buttons inside the row do their own thing
        if (!prot && !(e.target as Element).closest('a, button')) onToggle(a.id);
      }}
    >
      <button
        type="button"
        role="checkbox"
        class="check"
        aria-checked={checked}
        aria-disabled={prot}
        aria-label={prot ? `@${a.username} is protected` : `Select @${a.username}`}
        title={prot ? 'Protected. Press Override to select it.' : undefined}
        onClick={() => !prot && onToggle(a.id)}
      >
        <span class="check__box">{prot ? <Icon name="lock" size={14} /> : checked && <Icon name="check" size={14} />}</span>
      </button>
      <a class="arow__pic" href={href} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true" title={`Open @${a.username} in a new tab`}>
        <Avatar url={a.picUrl} username={a.username} fullName={a.fullName} noPic={a.defaultPic} size={44} />
      </a>
      <div class="arow__head">
        <div class="arow__l1">
          <a class="uname" href={href} target="_blank" rel="noopener noreferrer">
            @{a.username}
          </a>
          {a.isVerified && (
            <span class="verified" title="Verified">
              <Icon name="verified" size={14} />
            </span>
          )}
          {rel && <span class="rel">{rel}</span>}
        </div>
        <div class="arow__l2">
          {a.fullName && (
            <a class="fname" href={href} target="_blank" rel="noopener noreferrer" tabIndex={-1}>
              {a.fullName}
            </a>
          )}
          {sub && <span class="sub">{sub}</span>}
        </div>
      </div>
      <Stats a={a} />
      <div class="arow__foot">
        <div class="chips" aria-label="Reasons">
          {chips.map((c) => (
            <span class="chip">{c.label}</span>
          ))}
          {!signs.length && <span class="chip chip--quiet">No ghost signals</span>}
        </div>
        <div class="arow__l5">
          <Interactions a={a} />
          <Protections a={a} r={r} checked={checked} onToggle={onToggle} />
        </div>
      </div>
      <div class="arow__side">
        <button
          type="button"
          class={a.kept ? 'star is-on' : 'star'}
          aria-pressed={a.kept}
          aria-label={a.kept ? `Remove @${a.username} from keep list` : `Keep @${a.username}`}
          onClick={() => {
            if (!a.kept && checked) onToggle(a.id);
            void patchAccount(a.id, { kept: !a.kept });
          }}
        >
          <Icon name="star" size={20} filled={a.kept} />
        </button>
        {scores.value.size > 0 && <ScoreMeter score={r.score} threshold={threshold} />}
      </div>
    </div>
  );
}

/** number box where empty means "no limit" */
function Limit({ label, value, onChange, suffix }: { label: string; value: number | null; onChange: (v: number | null) => void; suffix?: string }) {
  return (
    <label class="numfield">
      <span class="numfield__label">{label}</span>
      <span class="numfield__box">
        <input
          type="number"
          inputMode="numeric"
          min={0}
          placeholder="Any"
          value={value ?? ''}
          onChange={(e) => {
            const input = e.target as HTMLInputElement;
            const n = input.value.trim() === '' ? null : Math.max(0, Math.round(Number(input.value)));
            const v = n == null || !Number.isFinite(n) ? null : n;
            input.value = v == null ? '' : String(v);
            onChange(v);
          }}
        />
        {suffix && <span class="numfield__suffix">{suffix}</span>}
      </span>
    </label>
  );
}

const OPEN_KEY = 'icn:filtersOpen';
const filtersOpen = signal<boolean>(
  (() => {
    try {
      const v = localStorage.getItem(OPEN_KEY);
      return v == null ? matchMedia('(min-width: 760px)').matches : v === '1';
    } catch {
      return true;
    }
  })(),
);
const setFiltersOpen = (on: boolean) => {
  filtersOpen.value = on;
  try {
    localStorage.setItem(OPEN_KEY, on ? '1' : '0');
  } catch {
    // not remembered
  }
};

function FilterPanel() {
  const f = filters.value;
  const set = (patch: Partial<Filters>) => setFilters({ ...filters.value, ...patch });
  const num = (key: NumFilterKey) => ({ value: f[key], onChange: (v: number | null) => set({ [key]: v }) });
  return (
    <div class="fpanel" id="icn-filters" role="region" aria-label="Filters">
      <div class="field">
        <span class="field__label">Show only</span>
        <div class="pills">
          {FLAG_FILTERS.map((x) => (
            <button type="button" class="pill" aria-pressed={f[x.key]} onClick={() => set({ [x.key]: !f[x.key] })}>
              {f[x.key] && <Icon name="check" size={14} />}
              {x.label}
            </button>
          ))}
        </div>
      </div>
      <div class="field">
        <span class="field__label">They interacted with you</span>
        <div class="pills">
          {ENGAGE_FILTERS.map((x) => (
            <button type="button" class="pill" aria-pressed={f[x.key]} onClick={() => set({ [x.key]: !f[x.key] })}>
              {f[x.key] ? <Icon name="check" size={14} /> : <Icon name={x.icon} size={14} />}
              {x.label}
            </button>
          ))}
        </div>
      </div>
      <div class="field">
        <span class="field__label">Numbers</span>
        <div class="fpanel__nums">
          <Limit label="Followers, at least" {...num('followersMin')} />
          <Limit label="Followers, at most" {...num('followersMax')} />
          <Limit label="Following, at least" {...num('followingMin')} />
          <Limit label="Following, at most" {...num('followingMax')} />
          <Limit label="Posts, at most" {...num('postsMax')} />
          <Limit label="No post for at least" suffix="years" {...num('quietYears')} />
          <Limit label="Following ÷ followers" suffix="×" {...num('ratioMin')} />
        </div>
        <div class="pills">
          {[1000, 2000, 3000, 4000, 5000].map((n) => (
            <button type="button" class="pill" aria-pressed={f.followingMin === n} onClick={() => set({ followingMin: f.followingMin === n ? null : n })}>
              {f.followingMin === n && <Icon name="check" size={14} />}
              Following {n / 1000}K+
            </button>
          ))}
        </div>
        <p class="explain">Empty means no limit. Number filters only match accounts the deep check has read.</p>
      </div>
      <div class="fpanel__row">
      <div class="field">
        <span class="field__label">
          Score <span class="tabnum">{f.scoreMin}–{f.scoreMax}</span>
        </span>
        <label class="range">
          <span>Min</span>
          <input type="range" min={0} max={100} step={5} value={f.scoreMin} aria-label="Minimum score" onInput={(e) => set({ scoreMin: Math.min(Number((e.target as HTMLInputElement).value), f.scoreMax) })} />
        </label>
        <label class="range">
          <span>Max</span>
          <input type="range" min={0} max={100} step={5} value={f.scoreMax} aria-label="Maximum score" onInput={(e) => set({ scoreMax: Math.max(Number((e.target as HTMLInputElement).value), f.scoreMin) })} />
        </label>
      </div>
      <div class="field">
        <span class="field__label">Selection</span>
        <Segmented
          label="Selection"
          value={f.checked}
          onChange={(v) => set({ checked: v })}
          options={[
            { value: 'any', label: 'All' },
            { value: 'checked', label: 'Ticked' },
            { value: 'unchecked', label: 'Not ticked' },
          ]}
        />
      </div>
      </div>
    </div>
  );
}

type Item = { t: 'head'; g: Group; open: boolean } | { t: 'acc'; a: Account; alt: boolean } | { t: 'cards'; key: string; items: Account[] };
const HEAD_H = 52;
const CARD_H = 262;
const CARD_MIN_W = 280;

function ProfileCard({ a, r, checked, threshold, onToggle }: { a: Account; r: ScoreResult; checked: boolean; threshold: number; onToggle: (id: string) => void }) {
  const prot = isProtected(a, r);
  const href = `https://www.instagram.com/${encodeURIComponent(a.username)}/`;
  const stats = profileStats(a);
  const p = isGone(a) ? undefined : a.profile;
  const last = stats?.[3];
  return (
    <div
      class={['pcard', checked && 'is-checked', prot && 'is-locked'].filter(Boolean).join(' ')}
      onClick={(e) => {
        if (!prot && !(e.target as Element).closest('a, button')) onToggle(a.id);
      }}
    >
      <div class="pcard__top">
        <button
          type="button"
          role="checkbox"
          class="check"
          aria-checked={checked}
          aria-disabled={prot}
          aria-label={prot ? `@${a.username} is protected` : `Select @${a.username}`}
          onClick={() => !prot && onToggle(a.id)}
        >
          <span class="check__box">{prot ? <Icon name="lock" size={14} /> : checked && <Icon name="check" size={14} />}</span>
        </button>
        {scores.value.size > 0 && <ScoreMeter score={r.score} threshold={threshold} />}
        {r.protections.length > 0 && (
          <span class="pcard__prot">
            <Protections a={a} r={r} checked={checked} onToggle={onToggle} />
          </span>
        )}
        <button
          type="button"
          class={a.kept ? 'star is-on' : 'star'}
          aria-pressed={a.kept}
          aria-label={a.kept ? `Remove @${a.username} from keep list` : `Keep @${a.username}`}
          onClick={() => {
            if (!a.kept && checked) onToggle(a.id);
            void patchAccount(a.id, { kept: !a.kept });
          }}
        >
          <Icon name="star" size={20} filled={a.kept} />
        </button>
      </div>
      <div class="pcard__id">
        <a class="pcard__pic" href={href} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true">
          <Avatar url={a.picUrl} username={a.username} fullName={a.fullName} noPic={a.defaultPic} size={72} />
        </a>
        <div class="pcard__names">
          <a class="uname" href={href} target="_blank" rel="noopener noreferrer">
            {a.username}
          </a>
          {a.isVerified && (
            <span class="verified" title="Verified">
              <Icon name="verified" size={14} />
            </span>
          )}
          <span class="pcard__full" dir="auto">
            {a.fullName || (a.followsMe && a.iFollow ? 'Mutual' : a.followsMe ? 'Follows you' : 'You follow')}
          </span>
        </div>
      </div>
      {stats ? (
        <dl class="pcard__stats">
          {[stats[2], stats[0], stats[1]].map((x) => (
            <div class={x.bad ? 'is-bad' : ''}>
              <dd class="tabnum">{x.count != null ? <Num key={a.id} n={x.count} inRow /> : x.value}</dd>
              <dt>{x.label.toLowerCase()}</dt>
            </div>
          ))}
        </dl>
      ) : (
        <p class="pcard__none">{isGone(a) ? 'Account gone or deactivated' : 'Not checked yet'}</p>
      )}
      <p class="pcard__bio" dir="auto">
        {p?.bio?.trim() || <span class="muted">{p ? 'No bio' : ''}</span>}
      </p>
      <p class={last?.bad ? 'pcard__last is-bad' : 'pcard__last'} title={last?.title}>
        <span>
          {last ? (
            <>
              Last post <strong>{last.value}</strong>
            </>
          ) : null}
        </span>
        <Interactions a={a} />
      </p>
    </div>
  );
}

function useCols(ref: { current: HTMLElement | null }): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => (cols.value = Math.max(1, Math.floor((el.clientWidth - 24) / CARD_MIN_W)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
}

function GroupHead({ g, open }: { g: Group; open: boolean }) {
  const s = scores.value;
  const free = g.items.filter((a) => !isProtected(a, scoreOf(s, a.id)));
  const sel = selected.value;
  const n = free.reduce((k, a) => k + (sel.has(a.id) ? 1 : 0), 0);
  const all = free.length > 0 && n === free.length;
  return (
    <div class="ghead">
      <button
        type="button"
        role="checkbox"
        class="check"
        aria-checked={all ? true : n > 0 ? 'mixed' : false}
        aria-disabled={!free.length}
        aria-label={`Select all ${free.length} in ${g.label}`}
        onClick={() => {
          if (!free.length) return;
          const next = new Set(sel);
          for (const a of free) all ? next.delete(a.id) : next.add(a.id);
          setSel(next);
        }}
      >
        <span class="check__box">{all ? <Icon name="check" size={14} /> : n > 0 ? <i class="check__dash" /> : null}</span>
      </button>
      <button type="button" class="ghead__label" aria-expanded={open} onClick={() => toggleGroup(g.key)}>
        <Icon name="chevron" size={16} class={open ? 'ghead__chev is-open' : 'ghead__chev'} />
        <span class="ghead__name">{g.label}</span>
        <span class="ghead__count tabnum">
          {g.items.length.toLocaleString()}
          {n > 0 && ` · ${n.toLocaleString()} ticked`}
        </span>
      </button>
    </div>
  );
}

function ConfirmSheet({ type, onClose }: { type: MainAction; onClose: () => void }) {
  const meta = ACTIONS[type];
  const sel = selected.value;
  const targets = accounts.value.filter((a) => sel.has(a.id) && appliesTo(type, a));
  const skipped = sel.size - targets.length;
  const [dry, setDry] = useState(settings.value.dryRun);
  const [eta, setEta] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => estimateDuration(targets.length, type))
      .catch(() => roughDuration(targets.length, settings.value.pacing, type))
      .then((ms) => live && setEta(ms));
    return () => {
      live = false;
    };
  }, [targets.length, type, settings.value.pacing]);

  const noun = type === 'remove_follower' ? (targets.length === 1 ? 'follower' : 'followers') : targets.length === 1 ? 'account' : 'accounts';
  const confirm = async () => {
    setBusy(true);
    const run = await attempt('Could not queue the run', () =>
      svc().scheduler.createRun(
        type,
        targets.map((a) => ({ id: a.id, username: a.username, picUrl: a.picUrl })),
        { dryRun: dry },
      ),
    );
    setBusy(false);
    if (!run) return;
    toast('success', `Queued ${targets.length.toLocaleString()} ${meta.noun}`, dry ? 'Dry run: nothing changes on Instagram.' : 'It runs slowly in the background. Keep this tab open.');
    selected.value = new Set();
    onClose();
    await loadRuns().catch(() => {});
    route.value = 'queue';
  };

  return (
    <Sheet
      title={`${meta.verb} ${targets.length.toLocaleString()} ${noun}?`}
      onClose={onClose}
      footer={
        <>
          <button type="button" class="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" class={type === 'block' ? 'btn btn--danger' : 'btn btn--primary'} disabled={!targets.length || busy} onClick={confirm}>
            {busy ? 'Queuing…' : dry ? `Start dry run` : `${meta.verb} ${targets.length.toLocaleString()}`}
          </button>
        </>
      }
    >
      <dl class="facts">
        <div>
          <dt>Accounts</dt>
          <dd class="tabnum">{targets.length.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Estimated time</dt>
          <dd>{eta == null ? '…' : targets.length ? `about ${fmtDuration(eta)}` : '—'}</dd>
        </div>
      </dl>
      {skipped > 0 && (
        <p class="note">
          <Icon name="info" size={16} />
          {skipped.toLocaleString()} selected {skipped === 1 ? 'account is' : 'accounts are'} skipped:{' '}
          {type === 'remove_follower' ? 'they don’t follow you.' : 'you don’t follow them.'}
        </p>
      )}
      <Toggle
        label="Dry run"
        checked={dry}
        onChange={setDry}
        hint={dry ? 'Goes through the list at the real pace but changes nothing on Instagram.' : 'Real actions on your account.'}
      />
      <div class="field">
        <span class="field__label">Speed</span>
        <ActionSpeed type={type} />
      </div>
      <p class="note note--warn">
        <Icon name="undo" size={16} />
        {meta.undoNote}
      </p>
    </Sheet>
  );
}

export function ReviewScreen() {
  const [draft, setDraft] = useState(text.value);
  const [confirm, setConfirm] = useState<MainAction | null>(null);

  useEffect(() => {
    const t = setTimeout(() => (text.value = draft), 140);
    return () => clearTimeout(t);
  }, [draft]);

  const rowH = useRowHeight();
  const listRef = useRef<HTMLDivElement>(null);
  useCols(listRef);
  const list = filtered.value;
  const sel = selected.value;
  const s = scores.value;
  const threshold = settings.value.scoring.threshold;
  const chips = activeFilterLabels(filters.value);
  const nFilters = chips.length;
  const all = accounts.value;
  const c = counts.value;

  let body;
  if (!accountsLoaded.value) body = <SkeletonRows count={7} height={rowH} />;
  else if (!all.length)
    body = (
      <Empty
        icon="scan"
        title="No accounts yet"
        action={
          <button type="button" class="btn btn--primary" onClick={() => (route.value = 'scan')}>
            Go to Scan
          </button>
        }
      >
        Run a scan to load your followers and the accounts you follow. Everything stays in this browser.
      </Empty>
    );
  else if (!list.length)
    body = (
      <Empty
        icon={tab.value === 'ghosts' ? 'shield' : 'search'}
        title={draft || nFilters ? 'Nothing matches' : tab.value === 'ghosts' ? 'No ghost suggestions' : 'Nothing here'}
        action={
          draft || nFilters ? (
            <button
              type="button"
              class="btn"
              onClick={() => {
                setDraft('');
                setFilters(EMPTY_FILTERS);
              }}
            >
              Clear search and filters
            </button>
          ) : undefined
        }
      >
        {draft || nFilters
          ? 'Try a shorter search or fewer filters.'
          : tab.value === 'ghosts'
            ? `No follower scores ${threshold} or more yet. Run the deep check, or lower the threshold in Settings.`
            : TABS.find((x) => x.id === tab.value)?.hint}
      </Empty>
    );
  else
    body = (
      <VirtualList
        items={rows.value}
        rowHeight={(x: Item) => (x.t === 'head' ? HEAD_H : x.t === 'cards' ? CARD_H + 12 : rowH)}
        label={TABS.find((x) => x.id === tab.value)!.label}
        getKey={(x) => (x.t === 'head' ? `g:${x.g.key}` : x.t === 'cards' ? `c:${x.key}` : x.a.id)}
        resetKey={`${tab.value}|${text.value}|${sort.value}|${group.value}|${view.value}|${JSON.stringify(filters.value)}`}
        padEnd={sel.size ? 140 : 24}
        render={(x) =>
          x.t === 'head' ? (
            <GroupHead g={x.g} open={x.open} />
          ) : x.t === 'cards' ? (
            <div class="pcards" style={{ gridTemplateColumns: `repeat(${cols.value}, minmax(0, 1fr))` }}>
              {x.items.map((a) => (
                <ProfileCard a={a} r={scoreOf(s, a.id)} checked={sel.has(a.id)} threshold={threshold} onToggle={toggleSel} />
              ))}
            </div>
          ) : <ReviewRow alt={x.alt} a={x.a} r={scoreOf(s, x.a.id)} t={tab.value} checked={sel.has(x.a.id)} threshold={threshold} onToggle={toggleSel} />}
      />
    );

  const chosen = sel.size ? all.filter((a) => sel.has(a.id)) : [];
  const n = (t: MainAction) => chosen.reduce((k, a) => k + (appliesTo(t, a) ? 1 : 0), 0);
  const preferred: MainAction = FOLLOWING_TABS.includes(tab.value) ? 'unfollow' : 'remove_follower';
  const other: MainAction = preferred === 'unfollow' ? 'remove_follower' : 'unfollow';
  const primary: MainAction = sel.size && !n(preferred) && n(other) ? other : preferred;
  const order: MainAction[] = primary === 'unfollow' ? ['unfollow', 'remove_follower', 'block'] : ['remove_follower', 'unfollow', 'block'];
  const nSelectable = selectable.value.length;
  const picked = selectable.value.reduce((k, a) => k + (sel.has(a.id) ? 1 : 0), 0);
  const allPicked = nSelectable > 0 && picked === nSelectable;
  const somePicked = picked > 0 && !allPicked;

  return (
    <div class="review">
      <h1 class="sr-only">Review</h1>
      <div class="review__top">
        <div class="tabs" role="tablist" aria-label="Lists">
          {TABS.map((t) => (
            <button
              type="button"
              role="tab"
              class="tab"
              aria-selected={tab.value === t.id}
              title={t.hint}
              onClick={() => (tab.value = t.id)}
            >
              {t.label}
              <span class="tab__count tabnum"><Num n={c[t.id]} plain /></span>
            </button>
          ))}
        </div>
        <div class="toolbar">
          <label class="search">
            <Icon name="search" size={18} />
            <input
              type="search"
              placeholder="Search"
              aria-label="Search username or name"
              value={draft}
              onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
            />
          </label>
          <button type="button" class="btn btn--icon-label" aria-label={`Filters${nFilters ? `, ${nFilters} active` : ''}`} aria-expanded={filtersOpen.value} aria-controls="icn-filters" onClick={() => setFiltersOpen(!filtersOpen.value)}>
            <Icon name="filter" size={18} />
            <span class="hide-sm">{filtersOpen.value ? 'Hide filters' : 'Filters'}</span>
            {nFilters > 0 && <span class="dot-count">{nFilters}</span>}
          </button>
          <Segmented
            label="View"
            value={view.value}
            onChange={setView}
            options={[
              { value: 'list', label: 'List' },
              { value: 'cards', label: 'Cards' },
            ]}
          />
          <label class="select">
            <Icon name="review" size={18} />
            <select aria-label="Group by" value={group.value} onChange={(e) => setGroup((e.target as HTMLSelectElement).value as GroupId)}>
              {GROUPS.map((o) => (
                <option value={o.id}>{o.id === 'none' ? o.label : `Group: ${o.label}`}</option>
              ))}
            </select>
          </label>
          <label class="select">
            <Icon name="sort" size={18} />
            <select aria-label="Sort by" value={sort.value} onChange={(e) => (sort.value = (e.target as HTMLSelectElement).value as SortId)}>
              {SORTS.map((o) => (
                <option value={o.id}>{o.label}</option>
              ))}
            </select>
          </label>
        </div>
        {filtersOpen.value && <FilterPanel />}
        {chips.length > 0 && (
          <div class="fchips" aria-label="Active filters">
            {chips.map((c) => (
              <button type="button" class="fchip" aria-label={`Remove filter ${c.label}`} onClick={() => setFilters({ ...filters.value, ...c.clear })}>
                {c.label}
                <Icon name="close" size={14} />
              </button>
            ))}
            <button type="button" class="link-btn" onClick={() => setFilters(EMPTY_FILTERS)}>
              Clear all
            </button>
          </div>
        )}
        {all.length > 0 && (
          <div class="listbar">
            <span class="listbar__count tabnum">
              {nSelectable > 0 && (
                <button
                  type="button"
                  role="checkbox"
                  class="check check--sm"
                  aria-checked={allPicked ? true : somePicked ? 'mixed' : false}
                  aria-label={allPicked ? 'Untick all shown' : `Tick all ${nSelectable} shown`}
                  onClick={() => {
                    const next = new Set(sel);
                    for (const a of selectable.value) allPicked ? next.delete(a.id) : next.add(a.id);
                    setSel(next);
                  }}
                >
                  <span class="check__box">{allPicked ? <Icon name="check" size={14} /> : somePicked ? <i class="check__dash" /> : null}</span>
                </button>
              )}
              {list.length.toLocaleString()} {list.length === 1 ? 'account' : 'accounts'}
              {group.value !== 'none' && ` in ${groups.value.length} ${groups.value.length === 1 ? 'group' : 'groups'}`}
            </span>
            <span class="listbar__actions">
              {nSelectable > 0 && !allPicked && (
                <button type="button" class="link-btn" onClick={() => setSel(new Set([...sel, ...selectable.value.map((a) => a.id)]))}>
                  Select all {nSelectable.toLocaleString()}
                </button>
              )}
              {sel.size > 0 && (
                <button type="button" class="link-btn" onClick={() => setSel(new Set())}>
                  Clear selection
                </button>
              )}
            </span>
          </div>
        )}
      </div>
      <div class="review__list" ref={listRef}>
        {body}
      </div>
      {sel.size > 0 && (
        <div class="actionbar" role="region" aria-label="Selected accounts">
          <div class="actionbar__info">
            <strong class="tabnum">{sel.size.toLocaleString()}</strong> selected
            {settings.value.dryRun && <Badge tone="accent">Dry run</Badge>}
          </div>
          <div class="actionbar__btns">
            {order.map((t) => {
              const k = n(t);
              const cls = t === primary ? 'btn btn--primary' : t === 'block' ? 'btn btn--danger-ghost' : 'btn';
              return (
                <button type="button" class={cls} disabled={!k} onClick={() => setConfirm(t)} aria-label={`${ACTIONS[t].button}, ${k} accounts`}>
                  {t === 'remove_follower' ? (
                    <>
                      <span class="hide-sm">Remove follower</span>
                      <span class="show-sm">Remove</span>
                    </>
                  ) : (
                    ACTIONS[t].button
                  )}
                  {k !== sel.size && k > 0 && <span class="btn__n tabnum">{k.toLocaleString()}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {confirm && <ConfirmSheet type={confirm} onClose={() => setConfirm(null)} />}
    </div>
  );
}
