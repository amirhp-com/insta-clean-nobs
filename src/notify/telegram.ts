import { bus } from '../events';
import { xfetch, type XRequest, type XResponse } from '../platform';
import type { Scheduler } from '../queue/scheduler';
import { buildReportCsv, buildReportHtml } from '../report/report';
import { getScanState, getSettings, kvGet, kvSet, saveSettings } from '../store/db';
import type { Run, ScanState, TelegramSettings } from '../types';
import { sleep } from '../util';
import { esc, hhmm, liveText, scanText, startText, summaryText } from './format';

export type Transport = (url: string, req: XRequest) => Promise<XResponse>;

let transport: Transport = xfetch;
/** swap the HTTP layer (tests); call without an argument to restore xfetch */
export const setTelegramTransport = (t?: Transport): void => {
  transport = t ?? xfetch;
};

interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
const realClock: Clock = { now: () => Date.now(), sleep: (ms) => sleep(ms) };
let clock: Clock = realClock;
export const setTelegramClock = (c?: Partial<Clock>): void => {
  clock = { ...realClock, ...c };
};

const EDIT_GAP_MS = 20_000;
const STALE_COMMAND_MS = 5 * 60_000;
const NET_BACKOFF_MS = [5_000, 15_000, 60_000];

export class TgError extends Error {
  code: number;
  constructor(code: number, description: string) {
    super(description);
    this.name = 'TgError';
    this.code = code;
  }
}
export class TgNetworkError extends Error {
  constructor() {
    super('Telegram is unreachable');
    this.name = 'TgNetworkError';
  }
}

type Params = Record<string, unknown> | FormData;

/** one Bot API call; waits out 429 retry_after; never puts the token into an error */
async function rawCall<T>(token: string, method: string, params: Params = {}): Promise<T> {
  const url = `https://api.telegram.org/bot${token}/${method}`;
  const req: XRequest =
    params instanceof FormData
      ? { method: 'POST', body: params }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params) };
  for (let attempt = 0; ; attempt++) {
    let res: XResponse;
    try {
      res = await transport(url, req);
    } catch {
      throw new TgNetworkError();
    }
    let body: any;
    try {
      body = res.json();
    } catch {
      body = undefined;
    }
    if (body?.ok) return body.result as T;
    const code: number = body?.error_code ?? res.status;
    if (code === 429 && attempt < 5) {
      await clock.sleep((body?.parameters?.retry_after ?? 1) * 1000);
      continue;
    }
    if (code >= 500) throw new TgNetworkError();
    throw new TgError(code, body?.description ?? `HTTP ${res.status}`);
  }
}

interface Chat {
  id: number;
  type: string;
  first_name?: string;
  last_name?: string;
  username?: string;
  title?: string;
}
interface Update {
  update_id: number;
  message?: { text?: string; date: number; chat: Chat };
}

const chatName = (c: Chat): string =>
  [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || c.title || String(c.id);

/** find the chat id from the bot's updates after the user pressed Start; returns undefined if not found yet */
export async function detectChatId(token: string): Promise<{ chatId: string; name: string } | undefined> {
  try {
    await rawCall(token, 'getMe');
  } catch (e) {
    if (e instanceof TgError && (e.code === 401 || e.code === 404)) {
      throw new Error('Telegram rejected this bot token (401). Copy it again from @BotFather.');
    }
    if (e instanceof TgNetworkError) throw new Error('Could not reach Telegram. Check your connection or VPN.');
    throw e;
  }
  const updates = await rawCall<Update[]>(token, 'getUpdates', { limit: 100, timeout: 0, allowed_updates: ['message'] });
  const priv = updates.filter((u) => u.message?.chat.type === 'private').reverse();
  const hit = priv.find((u) => u.message?.text?.startsWith('/start')) ?? priv[0];
  if (!hit?.message) return undefined;
  return { chatId: String(hit.message.chat.id), name: chatName(hit.message.chat) };
}

/** the menu Telegram shows next to the message box */
export const BOT_COMMANDS = [
  { command: 'live', description: 'Progress, kept up to date in one message' },
  { command: 'status', description: 'Progress right now' },
  { command: 'pause', description: 'Pause the run' },
  { command: 'resume', description: 'Resume the run' },
  { command: 'stop', description: 'Cancel the rest of the run' },
  { command: 'list', description: 'Usernames still waiting, as a file' },
  { command: 'help', description: 'All commands' },
];

/** put the commands in the bot's menu; harmless to repeat */
export async function registerCommands(token: string): Promise<void> {
  await rawCall(token, 'setMyCommands', { commands: BOT_COMMANDS });
}

export async function sendTest(token: string, chatId: string): Promise<void> {
  await registerCommands(token).catch(() => {});
  await rawCall(token, 'sendMessage', {
    chat_id: chatId,
    text: '<b>Insta Clean NoBS</b> is connected. Progress and reports will show up here.',
    parse_mode: 'HTML',
  });
}

const HELP =
  '<b>Commands</b>\n/live  progress, kept up to date in one message\n/status  current progress\n/pause  pause the run\n/resume  resume it\n' +
  '/stop  cancel the rest (needs <code>/stop confirm</code>)\n/list  remaining usernames as a file\n/help  this message';

const OFFSET_KEY = 'tg:offset';

/**
 * Subscribe to the bus: live progress message (edited in place), start/pause/resume/stop/done messages,
 * the usernames list, the final report files, and poll /status /pause /resume /stop /list while a run is active.
 * Returns an unsubscribe function.
 */
export function attachTelegram(scheduler: Scheduler): () => void {
  let alive = true;
  let chain: Promise<unknown> = Promise.resolve();
  let alerted = false;

  const announced = new Set<string>();
  const lastStatus = new Map<string, Run['status']>();
  let liveRun: Run | undefined;
  /** /live with no run going follows the scan instead */
  let scanLive: ScanState | undefined;
  let current = '';
  let lastText = '';
  let lastEditAt = 0;
  let trailing = false;

  let polling = false;
  let pollGen = 0;

  const cfg = async (): Promise<TelegramSettings | undefined> => {
    const t = (await getSettings()).telegram;
    return t.enabled && t.token && t.chatId ? t : undefined;
  };

  const noteUnreachable = (): void => {
    if (alerted) return;
    alerted = true;
    bus.emit('alert', { level: 'info', title: 'Telegram unreachable', body: 'Telegram unreachable, will retry' });
  };

  /** ordered queue: one operation at a time, in the order they were requested */
  const enqueue = <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    const p = chain.then(fn).catch(() => undefined);
    chain = p;
    return p;
  };

  /** API call with quiet backoff on network trouble; API errors are thrown */
  const api = async <T,>(c: TelegramSettings, method: string, params: Params): Promise<T | undefined> => {
    for (let i = 0; i <= NET_BACKOFF_MS.length; i++) {
      try {
        const r = await rawCall<T>(c.token, method, params);
        alerted = false;
        return r;
      } catch (e) {
        if (!(e instanceof TgNetworkError)) throw e;
        noteUnreachable();
        if (i < NET_BACKOFF_MS.length) await clock.sleep(NET_BACKOFF_MS[i]);
      }
    }
    return undefined;
  };

  const send = (text: string): Promise<number | undefined> =>
    enqueue(async () => {
      const c = await cfg();
      if (!c) return undefined;
      const m = await api<{ message_id: number }>(c, 'sendMessage', {
        chat_id: c.chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      });
      return m?.message_id;
    });

  const sendFile = (name: string, content: string, mime: string, caption?: string): Promise<unknown> =>
    enqueue(async () => {
      const c = await cfg();
      if (!c) return;
      const fd = new FormData();
      fd.append('chat_id', c.chatId);
      if (caption) {
        fd.append('caption', caption);
        fd.append('parse_mode', 'HTML');
      }
      fd.append('document', new Blob([content], { type: mime }), name);
      await api(c, 'sendDocument', fd);
    });

  // ---- live progress message ----

  const writeLive = async (): Promise<void> => {
    const run = liveRun;
    const c = await cfg();
    if ((!run && !scanLive) || !c) return;
    const text = run ? liveText(run, current, clock.now()) : scanText(scanLive!, clock.now());
    if (text === lastText) return;
    lastEditAt = clock.now();
    const params = { chat_id: c.chatId, text, parse_mode: 'HTML', disable_web_page_preview: true };
    try {
      if (c.liveMessageId) {
        try {
          await api(c, 'editMessageText', { ...params, message_id: c.liveMessageId });
          lastText = text;
          return;
        } catch (e) {
          if (!(e instanceof TgError)) throw e;
          if (/not modified/i.test(e.message)) {
            lastText = text;
            return;
          }
          if (!/message to edit not found/i.test(e.message)) return;
        }
      }
      const m = await api<{ message_id: number }>(c, 'sendMessage', params);
      if (m) {
        lastText = text;
        await saveSettings({ telegram: { ...c, liveMessageId: m.message_id } });
      }
    } catch {
      // a failed progress edit is not worth more noise
    }
  };

  const pushLive = async (force = false): Promise<void> => {
    if ((!liveRun && !scanLive) || !alive) return;
    const c = await cfg();
    if (!c) return;
    const wait = lastEditAt + EDIT_GAP_MS - clock.now();
    if (!force && c.liveMessageId && wait > 0) {
      if (!trailing) {
        trailing = true;
        void clock.sleep(wait).then(() => {
          trailing = false;
          void pushLive();
        });
      }
      return;
    }
    await enqueue(writeLive);
  };

  // ---- run lifecycle ----

  const announceStart = async (run: Run): Promise<void> => {
    announced.add(run.id);
    const c = await cfg();
    if (!c) return;
    lastText = '';
    lastEditAt = 0;
    current = '';
    liveRun = run;
    await saveSettings({ telegram: { ...c, liveMessageId: undefined } });
    const names = (await scheduler.items(run.id)).map((i) => i.username);
    await send(startText(run, names));
    if (names.length) {
      await sendFile(`usernames-${run.id}.txt`, names.join('\n') + '\n', 'text/plain', `${names.length} usernames`);
    }
    await pushLive(true);
  };

  const onState = async (run: Run): Promise<void> => {
    const prev = lastStatus.get(run.id);
    lastStatus.set(run.id, run.status);
    if (!(await cfg())) return;
    if (run.status === 'done') return;
    liveRun = run;
    if (!announced.has(run.id) && (run.status === 'running' || run.status === 'paused')) await announceStart(run);
    if (run.status === 'running' || run.status === 'paused') startPolling();
    if (prev !== run.status) {
      if (run.status === 'paused' && prev) {
        const when = run.resumeAt && run.resumeAt > clock.now() ? ` Resumes around ${hhmm(run.resumeAt)}.` : '';
        await send(`<b>Paused</b>${run.pauseReason ? `: ${esc(run.pauseReason)}` : ''}.${when}`);
      } else if (run.status === 'running' && prev === 'paused') {
        await send('<b>Resumed</b>');
      } else if (run.status === 'stopped') {
        await send(`<b>Stopped.</b> ${run.done} done, ${run.failed} failed, ${run.skipped} skipped of ${run.total}.`);
      }
    }
    await pushLive(run.status === 'stopped' || prev !== run.status);
    if (run.status === 'stopped') liveRun = undefined;
  };

  const onItem = ({ run, item }: { run: Run; item: { username: string } }): void => {
    lastStatus.set(run.id, run.status);
    liveRun = run;
    current = item.username;
    void pushLive();
  };

  const onDone = async (run: Run): Promise<void> => {
    lastStatus.set(run.id, 'done');
    if (!(await cfg())) return;
    liveRun = run;
    await pushLive(true);
    liveRun = undefined;
    await send(summaryText(run));
    try {
      const day = new Date(run.finishedAt ?? clock.now()).toISOString().slice(0, 10);
      await sendFile(`icn-report-${day}.html`, await buildReportHtml(run.id), 'text/html', 'Run report');
      await sendFile(`icn-report-${day}.csv`, await buildReportCsv(run.id), 'text/csv');
    } catch {
      await send('Could not build the report files.');
    }
  };

  const onAlert = (a: { level: string; title: string; body: string }): void => {
    if (a.level !== 'warn' && a.level !== 'error') return;
    void send(`<b>${a.level === 'error' ? 'Error' : 'Warning'}: ${esc(a.title)}</b>\n${esc(a.body)}`);
  };

  // ---- commands ----

  const handleCommand = async (text: string): Promise<void> => {
    const [head, ...args] = text.trim().split(/\s+/);
    const cmd = head.split('@')[0].toLowerCase();
    const run = await scheduler.currentRun();
    const active = run && (run.status === 'running' || run.status === 'paused' || run.status === 'queued');
    switch (cmd) {
      case '/status':
        await send(active ? liveText(run, current, clock.now()) : scanText(await getScanState(), clock.now()));
        break;
      case '/live': {
        // a fresh message at the bottom of the chat, edited in place from now on
        const c = await cfg();
        if (!c) break;
        if (active) liveRun = run;
        else scanLive = await getScanState();
        lastText = '';
        lastEditAt = 0;
        await saveSettings({ telegram: { ...c, liveMessageId: undefined } });
        await pushLive(true);
        if (!active && !Object.values(scanLive!.phases).some((p) => p.status === 'running' || p.status === 'paused')) scanLive = undefined;
        break;
      }
      case '/pause':
        if (!active) await send('No active run.');
        else if (run.status === 'paused') await send('Already paused.');
        else scheduler.pause('Paused from Telegram');
        break;
      case '/resume':
        if (!active) await send('No active run.');
        else if (run.status !== 'paused') await send('The run is not paused.');
        else scheduler.resume();
        break;
      case '/stop': {
        if (!active) {
          await send('No active run.');
          break;
        }
        if (args[0]?.toLowerCase() === 'confirm') {
          await scheduler.stop();
        } else {
          const left = run.total - run.done - run.failed - run.skipped;
          await send(`This cancels the remaining ${left} items. Send <code>/stop confirm</code> to go ahead.`);
        }
        break;
      }
      case '/list': {
        const left = run ? (await scheduler.items(run.id)).filter((i) => i.status === 'pending' || i.status === 'running') : [];
        if (!left.length) await send('Nothing left in the queue.');
        else await sendFile(`remaining-${run!.id}.txt`, left.map((i) => i.username).join('\n') + '\n', 'text/plain', `${left.length} remaining`);
        break;
      }
      case '/help':
      case '/start':
        await send(HELP);
        break;
      default:
        await send('Unknown command. Send /help for the list.');
    }
  };

  const onUpdate = async (u: Update, c: TelegramSettings): Promise<void> => {
    const m = u.message;
    if (!m?.text || String(m.chat.id) !== String(c.chatId)) return;
    if (clock.now() - m.date * 1000 > STALE_COMMAND_MS) return;
    if (!m.text.startsWith('/')) return;
    await handleCommand(m.text);
  };

  const pollLoop = async (gen: number): Promise<void> => {
    while (alive && polling && gen === pollGen) {
      const c = await cfg();
      if (!c) {
        // Telegram turned off: look again later
        await clock.sleep(30_000);
        continue;
      }
      const t0 = clock.now();
      try {
        const offset = await kvGet<number>(OFFSET_KEY, 0);
        // a working poll says nothing about sending, so it leaves the "unreachable" note alone
        const ups = await rawCall<Update[]>(c.token, 'getUpdates', { offset, timeout: 25, allowed_updates: ['message'] });
        for (const u of ups) {
          if (gen !== pollGen) break;
          await kvSet(OFFSET_KEY, u.update_id + 1);
          await onUpdate(u, c);
        }
        if (!ups.length && clock.now() - t0 < 1000) await clock.sleep(1000);
      } catch (e) {
        if (e instanceof TgNetworkError) noteUnreachable();
        await clock.sleep(e instanceof TgNetworkError ? 30_000 : 10_000);
      }
    }
    if (gen === pollGen) polling = false;
  };

  /** one tab answers commands; the others would only steal each other's updates */
  function startPolling(): void {
    if (polling || !alive) return;
    polling = true;
    const gen = ++pollGen;
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (!locks) {
      void pollLoop(gen);
      return;
    }
    void locks.request('icn-telegram-poll', () => pollLoop(gen)).catch(() => void pollLoop(gen));
  }
  function stopPolling(): void {
    polling = false;
    pollGen++;
  }

  const offs = [
    bus.on('run:state', (r) => void onState(r)),
    bus.on('run:item', onItem),
    bus.on('run:done', (r) => void onDone(r)),
    bus.on('alert', onAlert),
    bus.on('scan:state', (st) => {
      if (!scanLive || liveRun) return;
      scanLive = st;
      void pushLive();
    }),
  ];

  // commands work any time the tab is open, not only during a run
  void cfg().then((c) => {
    if (!alive || !c) return;
    startPolling();
    void registerCommands(c.token).catch(() => {});
  });

  // picked up after a reload in the middle of a run
  void scheduler.currentRun().then(async (run) => {
    if (!alive || !run || announced.has(run.id)) return;
    if (run.status !== 'running' && run.status !== 'paused') return;
    if (!(await cfg())) return;
    announced.add(run.id);
    lastStatus.set(run.id, run.status);
    liveRun = run;
    startPolling();
  });

  return () => {
    alive = false;
    stopPolling();
    offs.forEach((off) => off());
  };
}
