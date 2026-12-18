import { useState } from 'preact/hooks';
import type { PacingPreset, PacingSettings, ScorePreset, Settings } from '../../types';
import { PACING_PRESETS } from '../../defaults';
import { PRESET_THRESHOLDS } from '../../score/ghost';
import { exportBackup, importBackup, importMetaExport, type MetaImportResult } from '../../scan/import-export';
import { detectChatId, sendTest } from '../../notify/telegram';
import { requestNotificationPermission } from '../../notify/local';
import { downloadFile } from '../../report/report';
import { getSettings } from '../../store/db';
import { fmtCount } from '../../util';
import { Badge, Card, NumField, Segmented, Toggle } from '../components';
import { AppMark, Icon } from '../icons';
import { pacingSummary, perDay } from '../model';
import { accounts, attempt, loadAccounts, loadRuns, route, settings, toast, updateSettings } from '../state';

const RISKS = [
  { icon: 'alert' as const, text: 'Automating follows, unfollows and removals is against Instagram’s Terms of Use. Your account could be limited, or in rare cases disabled.' },
  { icon: 'queue' as const, text: 'Slow pacing lowers the risk, but nothing removes it. Start with the Safe preset and a dry run.' },
  { icon: 'shield' as const, text: 'If you use a VPN, keep it on one server. Jumping between countries looks like a login from a new place.' },
  { icon: 'lock' as const, text: 'Everything runs and stays in this browser. No server, no password, no account sharing.' },
];

export function WelcomeScreen() {
  const [ok, setOk] = useState(false);
  return (
    <div class="screen">
      <div class="screen__inner welcome">
        <AppMark size={64} />
        <h1 class="welcome__title">Insta Clean NoBS</h1>
        <p class="welcome__sub">Find ghost followers, review every one of them, and clean up slowly from your own browser.</p>
        <Card title="Before you start" tone="warn">
          <ul class="risks">
            {RISKS.map((r) => (
              <li>
                <Icon name={r.icon} size={18} />
                <span>{r.text}</span>
              </li>
            ))}
          </ul>
          <label class="checkline">
            <input type="checkbox" checked={ok} onChange={(e) => setOk((e.target as HTMLInputElement).checked)} />
            <span>I understand the risk and use this on my own account at my own pace.</span>
          </label>
          <button
            type="button"
            class="btn btn--primary btn--block"
            disabled={!ok}
            onClick={async () => {
              await updateSettings({ acceptedRisk: true });
              route.value = 'settings';
            }}
          >
            Continue to setup
          </button>
        </Card>
      </div>
    </div>
  );
}

const PACE_FIELDS: { key: keyof PacingSettings; label: string; suffix: string; min: number; max: number }[] = [
  { key: 'minDelaySec', label: 'Shortest gap', suffix: 's', min: 10, max: 3600 },
  { key: 'maxDelaySec', label: 'Longest gap', suffix: 's', min: 10, max: 7200 },
  { key: 'batchSize', label: 'Break after', suffix: 'actions', min: 1, max: 500 },
  { key: 'batchPauseMin', label: 'Break length', suffix: 'min', min: 0, max: 600 },
];

function PacingCard() {
  const p = settings.value.pacing;
  const setPreset = (preset: PacingPreset) =>
    void updateSettings({ pacing: preset === 'custom' ? { ...p, preset } : PACING_PRESETS[preset] });
  const edit = (patch: Partial<PacingSettings>) => {
    const next = { ...p, ...patch, preset: 'custom' as const };
    if (next.maxDelaySec < next.minDelaySec) next.maxDelaySec = next.minDelaySec;
    void updateSettings({ pacing: next });
  };
  const total = accounts.value.filter((a) => a.followsMe).length;
  const day = perDay(p);
  return (
    <Card title="Pacing">
      <Segmented
        label="Pacing preset"
        value={p.preset}
        onChange={setPreset}
        options={[
          { value: 'safe', label: 'Safe' },
          { value: 'balanced', label: 'Balanced' },
          { value: 'custom', label: 'Custom' },
        ]}
      />
      <p class="explain" aria-live="polite">
        {pacingSummary(p)}
        {total > 0 && day > 0 && <> At that pace, {fmtCount(total)} followers would take about {Math.ceil(total / day)} days.</>}
      </p>
      <div class="grid2">
        {PACE_FIELDS.map((f) => (
          <NumField label={f.label} suffix={f.suffix} min={f.min} max={f.max} value={p[f.key] as number} onChange={(v) => edit({ [f.key]: v })} />
        ))}
      </div>
      <h3 class="subhead">Daily limits</h3>
      <div class="grid3">
        <NumField label="Removals" min={0} max={1000} value={p.dailyCaps.remove_follower} onChange={(v) => edit({ dailyCaps: { ...p.dailyCaps, remove_follower: v } })} />
        <NumField label="Unfollows" min={0} max={1000} value={p.dailyCaps.unfollow} onChange={(v) => edit({ dailyCaps: { ...p.dailyCaps, unfollow: v } })} />
        <NumField label="Blocks" min={0} max={1000} value={p.dailyCaps.block} onChange={(v) => edit({ dailyCaps: { ...p.dailyCaps, block: v } })} />
      </div>
      <Toggle
        label="Only during active hours"
        hint="Real people sleep. Actions wait outside these hours."
        checked={!!p.activeHours}
        onChange={(on) => edit({ activeHours: on ? { start: 8, end: 24 } : null })}
      />
      {p.activeHours && (
        <div class="grid2">
          <NumField label="From" suffix=":00" min={0} max={23} value={p.activeHours.start} onChange={(v) => edit({ activeHours: { ...p.activeHours!, start: v } })} />
          <NumField label="Until" suffix=":00" min={1} max={24} value={p.activeHours.end} onChange={(v) => edit({ activeHours: { ...p.activeHours!, end: v } })} />
        </div>
      )}
    </Card>
  );
}

function ScoringCard() {
  const s = settings.value.scoring;
  const set = (patch: Partial<Settings['scoring']>) => void updateSettings({ scoring: { ...s, ...patch } });
  return (
    <Card title="Ghost score">
      <Segmented
        label="Score preset"
        value={s.preset}
        onChange={(preset: ScorePreset) => set({ preset, threshold: PRESET_THRESHOLDS[preset] })}
        options={[
          { value: 'strict', label: 'Strict' },
          { value: 'normal', label: 'Normal' },
          { value: 'gentle', label: 'Gentle' },
        ]}
      />
      <label class="slider">
        <span class="slider__head">
          <span>Suggest at score</span>
          <strong class="tabnum">{s.threshold}+</strong>
        </span>
        <input type="range" min={20} max={95} step={1} value={s.threshold} aria-label="Suggestion threshold" onInput={(e) => set({ threshold: Number((e.target as HTMLInputElement).value) })} />
        <span class="slider__scale" aria-hidden="true">
          <span>More suggestions</span>
          <span>Fewer, surer</span>
        </span>
      </label>
      <p class="explain">
        Mutuals, verified accounts, people who liked, commented, viewed your story or sent a DM, and your keep list are never suggested unless you
        override them on the row.
      </p>
    </Card>
  );
}

function MetaImportCard() {
  const [res, setRes] = useState<MetaImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Card title="Follow dates from Meta (optional)">
      <p class="explain">Instagram’s lists don’t say when someone followed you. Meta’s data export does, so suggestions can tell old ghosts from new followers.</p>
      <ol class="howto">
        <li>
          In Instagram open <strong>Accounts Center → Your information and permissions → Download your information</strong>.
        </li>
        <li>
          Choose <strong>Some of your information → Followers and following</strong>, format <strong>JSON</strong>, date range <strong>All time</strong>.
        </li>
        <li>When the email arrives, download the zip and pick it below (or the followers and following JSON files).</li>
      </ol>
      <label class={busy ? 'filepick is-busy' : 'filepick'}>
        <input
          type="file"
          accept=".zip,.json,application/zip,application/json"
          multiple
          disabled={busy}
          onChange={async (e) => {
            const input = e.target as HTMLInputElement;
            const files = [...(input.files ?? [])];
            input.value = '';
            if (!files.length) return;
            setBusy(true);
            const r = await attempt('Import failed', () => importMetaExport(files));
            setBusy(false);
            if (!r) return;
            setRes(r);
            toast('success', 'Follow dates imported', `${fmtCount(r.matched)} accounts matched.`);
            await loadAccounts().catch(() => {});
          }}
        />
        <Icon name="upload" size={18} />
        {busy ? 'Reading…' : 'Choose .zip or .json'}
      </label>
      {res && (
        <p class="note">
          <Icon name="check" size={16} />
          {fmtCount(res.followers)} followers and {fmtCount(res.following)} following read, {fmtCount(res.matched)} matched your saved accounts.
        </p>
      )}
    </Card>
  );
}

function TelegramCard() {
  const tg = settings.value.telegram;
  const [token, setToken] = useState(tg.token);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState<'' | 'detect' | 'test'>('');
  const [chatName, setChatName] = useState('');
  const save = (patch: Partial<Settings['telegram']>) => updateSettings({ telegram: { ...settings.value.telegram, ...patch } });
  const tokenOk = /^\d+:[\w-]{20,}$/.test(token.trim());

  return (
    <Card title="Telegram updates" actions={tg.enabled && tg.chatId ? <Badge tone="success">On</Badge> : undefined}>
      <p class="explain">
        Get progress, pauses and the final report in Telegram, and reply /pause, /resume or /status. Messages go straight from this browser to
        Telegram. Where Telegram is blocked you may need a VPN for it to connect.
      </p>
      <ol class="wizard">
        <li class={tokenOk ? 'is-done' : ''}>
          <span class="wizard__n">1</span>
          <div>
            <p>
              Open{' '}
              <a href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer">
                @BotFather
              </a>
              , send <code>/newbot</code>, and paste the token it gives you.
            </p>
            <div class="inputline">
              <input
                type={show ? 'text' : 'password'}
                class="input"
                placeholder="123456789:AA…"
                aria-label="Bot token"
                autocomplete="off"
                spellcheck={false}
                value={token}
                onInput={(e) => setToken((e.target as HTMLInputElement).value)}
                onBlur={() => token.trim() !== tg.token && save({ token: token.trim(), chatId: '', enabled: false })}
              />
              <button type="button" class="btn" onClick={() => setShow(!show)} aria-pressed={show}>
                {show ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>
        </li>
        <li class={tg.chatId ? 'is-done' : ''}>
          <span class="wizard__n">2</span>
          <div>
            <p>Open your new bot in Telegram and press Start.</p>
            <button
              type="button"
              class="btn"
              disabled={!tokenOk || !!busy}
              onClick={async () => {
                setBusy('detect');
                await save({ token: token.trim() });
                const r = await attempt('Could not reach Telegram', async () => (await detectChatId(token.trim())) ?? null);
                setBusy('');
                if (r) {
                  setChatName(r.name);
                  await save({ chatId: r.chatId });
                  toast('success', `Found ${r.name}`);
                } else if (r === null) {
                  toast('warn', 'No Start message yet', 'Press Start in your bot, wait a few seconds, then try again.');
                }
              }}
            >
              {busy === 'detect' ? 'Looking…' : 'I pressed Start'}
            </button>
            {tg.chatId && <span class="muted"> Connected{chatName ? ` to ${chatName}` : ''}.</span>}
          </div>
        </li>
        <li>
          <span class="wizard__n">3</span>
          <div>
            <p>Send a test message, then turn updates on.</p>
            <div class="btn-row btn-row--tight">
              <button
                type="button"
                class="btn"
                disabled={!tg.chatId || !!busy}
                onClick={async () => {
                  setBusy('test');
                  const r = await attempt('Test message failed', async () => {
                    await sendTest(tg.token, tg.chatId);
                    return true;
                  });
                  setBusy('');
                  if (r) toast('success', 'Test message sent', 'Check your Telegram.');
                }}
              >
                <Icon name="send" size={18} /> {busy === 'test' ? 'Sending…' : 'Send test'}
              </button>
            </div>
          </div>
        </li>
      </ol>
      <Toggle label="Send updates to Telegram" checked={tg.enabled} disabled={!tg.chatId} onChange={(enabled) => void save({ enabled })} />
    </Card>
  );
}

function BackupCard() {
  return (
    <Card title="Backup">
      <p class="explain">All saved accounts, runs and settings in one JSON file. The Telegram token is left out.</p>
      <div class="btn-row btn-row--tight">
        <button
          type="button"
          class="btn"
          onClick={async () => {
            const blob = await attempt('Backup failed', () => exportBackup());
            if (!blob) return;
            downloadFile(`insta-clean-nobs-backup-${new Date().toISOString().slice(0, 10)}.json`, blob, 'application/json');
          }}
        >
          <Icon name="download" size={18} /> Export backup
        </button>
        <label class="btn filepick--btn">
          <input
            type="file"
            accept=".json,application/json"
            onChange={async (e) => {
              const input = e.target as HTMLInputElement;
              const file = input.files?.[0];
              input.value = '';
              if (!file) return;
              const r = await attempt('Restore failed', () => importBackup(file));
              if (!r) return;
              toast('success', 'Backup restored', `${fmtCount(r.accounts)} accounts, ${fmtCount(r.runs)} runs.`);
              settings.value = await getSettings();
              await Promise.all([loadAccounts(), loadRuns()]).catch(() => {});
            }}
          />
          <Icon name="upload" size={18} /> Restore
        </label>
      </div>
    </Card>
  );
}

export function SettingsScreen() {
  const st = settings.value;
  return (
    <div class="screen">
      <div class="screen__inner">
        <header class="page-head">
          <h1 class="page-title">Settings</h1>
          <p class="page-sub">Pacing, scoring and where updates go. Changes save right away.</p>
        </header>

        {!accounts.value.length && (
          <div class="callout callout--accent">
            <Icon name="info" />
            <div>
              <strong>Next: your first scan</strong>
              <p>Check pacing and keep dry run on for the first round. Then scan your lists.</p>
              <button type="button" class="btn btn--primary btn--sm" onClick={() => (route.value = 'scan')}>
                Go to Scan
              </button>
            </div>
          </div>
        )}

        <Card tone={st.dryRun ? undefined : 'warn'}>
          <Toggle
            label="Dry run"
            checked={st.dryRun}
            onChange={(dryRun) => void updateSettings({ dryRun })}
            hint={st.dryRun ? 'On: runs go through the list at the real pace but change nothing on Instagram.' : 'Off: runs act on your account for real.'}
          />
        </Card>

        <PacingCard />
        <ScoringCard />
        <MetaImportCard />
        <TelegramCard />

        <Card title="Notifications">
          <Toggle
            label="Browser notifications"
            hint="A system notification when a run pauses, fails or finishes."
            checked={st.notifyLocal}
            onChange={async (on) => {
              if (on) {
                const granted = await requestNotificationPermission().catch(() => false);
                if (!granted) toast('warn', 'Notifications are blocked', 'Allow them for instagram.com in your browser settings.');
              }
              await updateSettings({ notifyLocal: on });
            }}
          />
        </Card>

        <BackupCard />

        <Card title="Appearance">
          <Segmented
            label="Theme"
            value={st.theme}
            onChange={(theme) => void updateSettings({ theme })}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </Card>

        <Card title="Safety">
          <ul class="risks">
            {RISKS.map((r) => (
              <li>
                <Icon name={r.icon} size={18} />
                <span>{r.text}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
