// Speed controls, shown in Settings and next to the work they affect.
import type { ActionType, PacingPreset, PacingSettings } from '../../types';
import { fmtDuration } from '../../util';
import { Num, NumField, Segmented, Toggle } from '../components';
import { Icon } from '../icons';
import { DEEP_SPEEDS, SPEEDS, deepDuration, deepPresetOf, deepSummary, pacingSummary, perDay, setRange, withActionPreset, withDeepPreset } from '../model';
import { accounts, scan, settings, updateSettings } from '../state';

const save = (pacing: PacingSettings) => void updateSettings({ pacing });

function FastNote({ preset, what }: { preset: PacingPreset; what: string }) {
  if (preset !== 'fast') return null;
  return (
    <p class="note note--warn">
      <Icon name="alert" size={16} />
      Instagram is more likely to limit {what} at this speed. If it does, the app pauses and waits.
    </p>
  );
}

/** Speed of removals, unfollows and blocks. `full` always shows every number, otherwise only Custom does. */
function RetryControls() {
  const st = settings.value;
  return (
    <>
      <Toggle
        label="Try again on its own"
        hint={
          st.autoRetry
            ? `When Instagram refuses, the run or the scan waits ${st.retryWaitMin} min, then tries again. The wait doubles each time it is refused again in a row.`
            : 'When Instagram refuses actions the run stays paused until you press Resume.'
        }
        checked={st.autoRetry}
        onChange={(autoRetry) => void updateSettings({ autoRetry })}
      />
      {st.autoRetry && (
        <div class="grid2">
          <NumField label="First wait" suffix="min" min={1} max={720} value={st.retryWaitMin} onChange={(retryWaitMin) => void updateSettings({ retryWaitMin })} />
        </div>
      )}
    </>
  );
}

export function ActionSpeed({ full, type = 'remove_follower' }: { full?: boolean; type?: ActionType }) {
  const p = settings.value.pacing;
  const edit = (patch: Partial<PacingSettings>) => save({ ...p, ...patch, preset: 'custom' });
  const gap = (patch: { lo?: number; hi?: number }) => {
    const [minDelaySec, maxDelaySec] = setRange([p.minDelaySec, p.maxDelaySec], patch);
    edit({ minDelaySec, maxDelaySec });
  };
  const cap = (k: ActionType) => (v: number) => edit({ dailyCaps: { ...p.dailyCaps, [k]: v } });
  const total = full ? accounts.value.filter((a) => a.followsMe).length : 0;
  const day = perDay(p, type);
  return (
    <div class="speed">
      <Segmented label="Remove and unfollow speed" value={p.preset} onChange={(v) => save(withActionPreset(p, v))} options={SPEEDS} />
      <p class="explain" aria-live="polite">
        {pacingSummary(p, type)}
        {total > 0 && day > 0 && <> At that pace, <Num n={total} /> followers would take about {Math.ceil(total / day)} days.</>}
      </p>
      {p.maxDelaySec < 20 ? (
        <p class="note note--warn">
          <Icon name="alert" size={16} />
          At this speed Instagram may well block removals for hours or days, or limit your account. If it does, the app has to wait; going on would not work.
        </p>
      ) : (
        <FastNote preset={p.preset} what="your account" />
      )}
      <RetryControls />
      {(full || p.preset === 'custom') && (
        <>
          <div class="grid2">
            <NumField label="Shortest gap" suffix="s" min={2} max={3600} value={p.minDelaySec} onChange={(lo) => gap({ lo })} />
            <NumField label="Longest gap" suffix="s" min={2} max={7200} value={p.maxDelaySec} onChange={(hi) => gap({ hi })} />
            <NumField label="Break after" suffix="actions" min={1} max={500} value={p.batchSize} onChange={(batchSize) => edit({ batchSize })} />
            <NumField label="Break length" suffix="min" min={0} max={600} value={p.batchPauseMin} onChange={(batchPauseMin) => edit({ batchPauseMin })} />
          </div>
          <p class="explain">Set Break length to 0 for no breaks.</p>
          <h3 class="subhead">Daily limits</h3>
          <div class="grid3">
            <NumField label="Removals" min={0} max={10000} value={p.dailyCaps.remove_follower} onChange={cap('remove_follower')} />
            <NumField label="Unfollows" min={0} max={10000} value={p.dailyCaps.unfollow} onChange={cap('unfollow')} />
            <NumField label="Blocks" min={0} max={10000} value={p.dailyCaps.block} onChange={cap('block')} />
          </div>
          <Toggle
            label="Only during active hours"
            hint="Real people sleep. Actions wait outside these hours."
            checked={!!p.activeHours}
            onChange={(on) => edit({ activeHours: on ? { start: 8, end: 24 } : null })}
          />
          {p.activeHours && (
            <div class="grid2">
              <NumField label="From" suffix=":00" min={0} max={23} value={p.activeHours.start} onChange={(start) => edit({ activeHours: { ...p.activeHours!, start } })} />
              <NumField label="Until" suffix=":00" min={1} max={24} value={p.activeHours.end} onChange={(end) => edit({ activeHours: { ...p.activeHours!, end } })} />
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Speed of the scan, above all the deep check. */
export function DeepSpeed({ full }: { full?: boolean }) {
  const p = settings.value.pacing;
  const preset = deepPresetOf(p);
  const edit = (patch: Partial<PacingSettings>) => save({ ...p, ...patch, profilePreset: 'custom' });
  const left = scan.value.profileQueue.length;
  return (
    <div class="speed">
      <Segmented label="Deep check speed" value={preset} onChange={(v) => save(withDeepPreset(p, v))} options={DEEP_SPEEDS} />
      <p class="explain" aria-live="polite">
        {deepSummary(p)}
        {left > 0 && <> The <Num n={left} /> still waiting take up to {fmtDuration(deepDuration(left, p))}.</>}
      </p>
      {preset === 'max' || (p.profileParallel ?? 1) > 1 ? (
        <p class="note note--warn">
          <Icon name="alert" size={16} />
          This many requests an hour is far past normal use. Expect Instagram to say "wait a few minutes" often; the scan waits and goes on by itself. It can also ask for a security check or limit the account.
        </p>
      ) : (
        <FastNote preset={preset} what="the scan" />
      )}
      <RetryControls />
      {(full || preset === 'custom') && (
        <div class="grid3">
          <NumField label="Shortest gap" suffix="s" min={0} max={600} value={p.profileDelaySec[0]} onChange={(lo) => edit({ profileDelaySec: setRange(p.profileDelaySec, { lo }) })} />
          <NumField label="Longest gap" suffix="s" min={0} max={1200} value={p.profileDelaySec[1]} onChange={(hi) => edit({ profileDelaySec: setRange(p.profileDelaySec, { hi }) })} />
          <NumField label="Requests a day" min={50} max={200000} value={p.profileDailyCap} onChange={(profileDailyCap) => edit({ profileDailyCap })} />
          <NumField label="At the same time" min={1} max={8} value={p.profileParallel ?? 1} onChange={(profileParallel) => edit({ profileParallel })} />
        </div>
      )}
    </div>
  );
}
