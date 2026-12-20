import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bus } from '../src/events';
import {
  attachTelegram as attachRaw,
  detectChatId,
  sendTest,
  setTelegramClock,
  setTelegramTransport,
} from '../src/notify/telegram';
import type { Scheduler } from '../src/queue/scheduler';
import { AppDB, db, kvGet, saveSettings, setDb } from '../src/store/db';
import type { QueueItem, Run } from '../src/types';

interface Call {
  method: string;
  params: any;
  form?: FormData;
}

let calls: Call[];
let nowMs: number;
let sleeps: number[];
let handlers: Record<string, (c: Call) => any>;
let updates: any[];
let offs: (() => void)[] = [];
const fileNames = new WeakMap<FormData, string>();
const attachTelegram = (s: Scheduler) => {
  const off = attachRaw(s);
  offs.push(off);
  return off;
};
const nameOf = (c: Call) => fileNames.get(c.form!) ?? '';

const reply = (status: number, body: unknown) => ({ status, text: JSON.stringify(body), json: () => body as any });
const ok = (result: unknown) => reply(200, { ok: true, result });

beforeEach(async () => {
  setDb(new AppDB('test-' + Math.random()));
  const append = FormData.prototype.append;
  vi.spyOn(FormData.prototype, 'append').mockImplementation(function (this: FormData, k: string, v: any, name?: string) {
    if (name) fileNames.set(this, name);
    return append.call(this, k, v, name as any);
  } as any);
  calls = [];
  sleeps = [];
  handlers = {};
  updates = [];
  nowMs = Date.UTC(2026, 0, 5, 10);
  let nextId = 100;
  setTelegramClock({
    now: () => nowMs,
    sleep: async (ms) => {
      sleeps.push(ms);
      nowMs += ms;
      await new Promise((r) => setTimeout(r, 2));
    },
  });
  setTelegramTransport(async (url, req) => {
    const method = url.split('/').pop()!;
    const form = req.body instanceof FormData ? req.body : undefined;
    const params = form ? Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === 'string')) : JSON.parse((req.body as string) ?? '{}');
    const call = { method, params, form };
    calls.push(call);
    if (handlers[method]) return handlers[method](call);
    if (method === 'getUpdates') {
      if (updates.length) return ok(updates.splice(0));
      await new Promise((r) => setTimeout(r, 15));
      return ok([]);
    }
    if (method === 'sendMessage') return ok({ message_id: nextId++ });
    return ok(true);
  });
  await saveSettings({ telegram: { enabled: true, token: 'TOKEN', chatId: '42' } });
});

afterEach(() => {
  offs.forEach((o) => o());
  offs = [];
  vi.restoreAllMocks();
  setTelegramTransport();
  setTelegramClock();
});

const mkRun = (over: Partial<Run> = {}): Run => ({
  id: 'r1',
  createdAt: nowMs,
  startedAt: nowMs,
  type: 'remove_follower',
  isUndo: false,
  status: 'running',
  dryRun: false,
  total: 4,
  done: 0,
  failed: 0,
  skipped: 0,
  ...over,
});

const mkItems = (n: number): QueueItem[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `r1:${i}`,
    runId: 'r1',
    userId: String(i),
    username: `user${i}`,
    type: 'remove_follower' as const,
    status: 'pending' as const,
    attempts: 0,
    seq: i,
  }));

function fakeScheduler(run: Run | undefined, items: QueueItem[] = []) {
  const s = {
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(async () => {}),
    currentRun: vi.fn(async () => run),
    items: vi.fn(async () => items),
  };
  return s as unknown as Scheduler & typeof s;
}

const methods = (m: string) => calls.filter((c) => c.method === m);
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 5));
};

describe('detectChatId', () => {
  it('returns the latest private chat that sent /start', async () => {
    handlers.getMe = () => ok({ id: 1 });
    handlers.getUpdates = () =>
      ok([
        { update_id: 1, message: { text: '/start', date: 1, chat: { id: 7, type: 'private', first_name: 'Old' } } },
        { update_id: 2, message: { text: '/start', date: 2, chat: { id: 99, type: 'group', title: 'g' } } },
        { update_id: 3, message: { text: '/start', date: 3, chat: { id: 8, type: 'private', first_name: 'Sam', last_name: 'Lee' } } },
        { update_id: 4, message: { text: 'hello', date: 4, chat: { id: 9, type: 'private', first_name: 'Zed' } } },
      ]);
    expect(await detectChatId('TOKEN')).toEqual({ chatId: '8', name: 'Sam Lee' });
  });

  it('falls back to any private message, and undefined when there is none', async () => {
    handlers.getMe = () => ok({ id: 1 });
    handlers.getUpdates = () => ok([{ update_id: 4, message: { text: 'hi', date: 4, chat: { id: 9, type: 'private', username: 'zed' } } }]);
    expect((await detectChatId('TOKEN'))?.chatId).toBe('9');
    handlers.getUpdates = () => ok([]);
    expect(await detectChatId('TOKEN')).toBeUndefined();
  });

  it('throws a clear error on 401 without leaking the token', async () => {
    handlers.getMe = () => reply(401, { ok: false, error_code: 401, description: 'Unauthorized' });
    const err = await detectChatId('SECRET123').catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/401/);
    expect(err.message).not.toContain('SECRET123');
  });
});

describe('rate limits', () => {
  it('waits retry_after and retries a 429', async () => {
    let n = 0;
    handlers.sendMessage = () =>
      n++ === 0 ? reply(429, { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 7 } }) : ok({ message_id: 1 });
    await sendTest('TOKEN', '42');
    expect(methods('sendMessage')).toHaveLength(2);
    expect(sleeps).toEqual([7000]);
  });
});

describe('run messages', () => {
  it('announces the start with an inline list, a file, and one live message', async () => {
    const off = attachTelegram(fakeScheduler(mkRun(), mkItems(4)));
    bus.emit('run:state', mkRun({ dryRun: true }));
    await vi.waitFor(() => expect(methods('sendDocument')).toHaveLength(1));
    await vi.waitFor(() => expect(methods('sendMessage')).toHaveLength(2));
    const [start, live] = methods('sendMessage');
    expect(start.params.text).toContain('Started:');
    expect(start.params.text).toContain('remove 4 followers (dry run)');
    expect(start.params.text).toContain('@user3');
    expect(start.params.parse_mode).toBe('HTML');
    expect(live.params.text).toContain('░');
    const file = methods('sendDocument')[0].form!.get('document') as File;
    expect(nameOf(methods('sendDocument')[0])).toMatch(/\.txt$/);
    expect(await file.text()).toBe('user0\nuser1\nuser2\nuser3\n');
    off();
  });

  it('sends only a file for more than 100 users', async () => {
    const off = attachTelegram(fakeScheduler(mkRun({ total: 150 }), mkItems(150)));
    bus.emit('run:state', mkRun({ total: 150 }));
    await vi.waitFor(() => expect(methods('sendDocument')).toHaveLength(1));
    expect(methods('sendMessage')[0].params.text).not.toContain('@user1');
    off();
  });

  it('sends pause, resume and stop messages and escapes content', async () => {
    const off = attachTelegram(fakeScheduler(mkRun(), mkItems(2)));
    bus.emit('run:state', mkRun());
    await vi.waitFor(() => expect(methods('sendMessage')).toHaveLength(2));
    bus.emit('run:state', mkRun({ status: 'paused', pauseReason: 'cooldown <b>' }));
    await vi.waitFor(() => expect(methods('sendMessage').some((c) => c.params.text.startsWith('<b>Paused</b>'))).toBe(true));
    expect(methods('sendMessage').find((c) => c.params.text.startsWith('<b>Paused'))!.params.text).toContain('cooldown &lt;b&gt;');
    bus.emit('run:state', mkRun());
    await vi.waitFor(() => expect(methods('sendMessage').some((c) => c.params.text === '<b>Resumed</b>')).toBe(true));
    bus.emit('run:state', mkRun({ status: 'stopped' }));
    await vi.waitFor(() => expect(methods('sendMessage').some((c) => c.params.text.startsWith('<b>Stopped.'))).toBe(true));
    off();
  });

  it('forwards warn and error alerts but not info', async () => {
    const off = attachTelegram(fakeScheduler(undefined));
    bus.emit('alert', { level: 'info', title: 'fyi', body: 'x' });
    bus.emit('alert', { level: 'warn', title: 'Slow down', body: 'rate <limit>' });
    await vi.waitFor(() => expect(methods('sendMessage')).toHaveLength(1));
    expect(methods('sendMessage')[0].params.text).toContain('Warning: Slow down');
    expect(methods('sendMessage')[0].params.text).toContain('rate &lt;limit&gt;');
    off();
  });

  it('sends the summary and both report files when the run is done', async () => {
    await db.runs.put(mkRun({ status: 'done', finishedAt: nowMs + 1000, done: 2, total: 2 }));
    await db.items.bulkPut(mkItems(2).map((i) => ({ ...i, status: 'done' as const })));
    const off = attachTelegram(fakeScheduler(mkRun(), mkItems(2)));
    bus.emit('run:state', mkRun({ total: 2 }));
    await vi.waitFor(() => expect(methods('sendMessage')).toHaveLength(2));
    bus.emit('run:done', mkRun({ status: 'done', done: 2, total: 2, finishedAt: nowMs + 1000 }));
    await vi.waitFor(() => expect(methods('sendDocument')).toHaveLength(3));
    expect(methods('sendMessage').some((c) => c.params.text.startsWith('<b>Finished:'))).toBe(true);
    const names = methods('sendDocument').map((c) => nameOf(c));
    expect(names.some((n) => n.endsWith('.html'))).toBe(true);
    expect(names.some((n) => n.endsWith('.csv'))).toBe(true);
    off();
  });
});

describe('live message', () => {
  const started = async () => {
    const sched = fakeScheduler(mkRun(), mkItems(4));
    const off = attachTelegram(sched);
    bus.emit('run:state', mkRun());
    await vi.waitFor(() => expect(methods('sendMessage')).toHaveLength(2));
    await vi.waitFor(async () => expect((await db.kv.get('settings')) as any).toBeTruthy());
    return off;
  };
  const item = (run: Run, name: string) => bus.emit('run:item', { run, item: { ...mkItems(1)[0], username: name } });

  it('edits in place, at most once per 20 seconds, and only when the text changed', async () => {
    const off = await started();
    const liveId = methods('sendMessage')[1] && (await vi.waitFor(async () => {
      const s = (await db.kv.get('settings'))!.value as any;
      expect(s.telegram.liveMessageId).toBeTruthy();
      return s.telegram.liveMessageId;
    }));
    nowMs += 25_000;
    item(mkRun({ done: 1 }), 'alice');
    await vi.waitFor(() => expect(methods('editMessageText')).toHaveLength(1));
    expect(methods('editMessageText')[0].params.message_id).toBe(liveId);
    expect(methods('editMessageText')[0].params.text).toContain('@alice');

    // inside the window: held back, then flushed once, with the latest text
    item(mkRun({ done: 2 }), 'bob');
    item(mkRun({ done: 3 }), 'carol');
    await flush();
    await vi.waitFor(() => expect(methods('editMessageText')).toHaveLength(2));
    expect(methods('editMessageText')[1].params.text).toContain('@carol');
    expect(sleeps.some((s) => s > 0 && s <= 20_000)).toBe(true);

    // same text again: no call
    nowMs += 30_000;
    item(mkRun({ done: 3 }), 'carol');
    await flush();
    expect(methods('editMessageText')).toHaveLength(2);
    off();
  });

  it('sends a new live message when the old one is gone', async () => {
    const off = await started();
    handlers.editMessageText = () => reply(400, { ok: false, error_code: 400, description: 'Bad Request: message to edit not found' });
    nowMs += 25_000;
    item(mkRun({ done: 1 }), 'alice');
    await vi.waitFor(() => expect(methods('sendMessage')).toHaveLength(3));
    expect(methods('sendMessage')[2].params.text).toContain('@alice');
    await vi.waitFor(async () => {
      const s = (await db.kv.get('settings'))!.value as any;
      expect(s.telegram.liveMessageId).toBe(102);
    });
    off();
  });
});

describe('commands', () => {
  const upd = (id: number, text: string, chat = 42, date = Math.floor(nowMs / 1000)) => ({
    update_id: id,
    message: { text, date, chat: { id: chat, type: 'private' } },
  });

  const begin = async (run: Run) => {
    const sched = fakeScheduler(run, mkItems(4));
    const off = attachTelegram(sched);
    bus.emit('run:state', run);
    await vi.waitFor(() => expect(methods('getUpdates').length).toBeGreaterThan(0));
    return { sched, off };
  };

  it('/pause and /resume call the scheduler; offset is persisted', async () => {
    const { sched, off } = await begin(mkRun());
    updates.push(upd(10, '/pause'));
    await vi.waitFor(() => expect(sched.pause).toHaveBeenCalled());
    await vi.waitFor(async () => expect(await kvGet('tg:offset', 0)).toBe(11));
    sched.currentRun.mockResolvedValue(mkRun({ status: 'paused' }));
    updates.push(upd(11, '/resume@my_bot'));
    await vi.waitFor(() => expect(sched.resume).toHaveBeenCalled());
    expect(methods('getUpdates').at(-1)!.params.timeout).toBe(25);
    off();
  });

  it('/stop asks for confirmation, /stop confirm stops', async () => {
    const { sched, off } = await begin(mkRun());
    updates.push(upd(20, '/stop'));
    await vi.waitFor(() => expect(methods('sendMessage').some((c) => c.params.text.includes('/stop confirm'))).toBe(true));
    expect(sched.stop).not.toHaveBeenCalled();
    updates.push(upd(21, '/stop confirm'));
    await vi.waitFor(() => expect(sched.stop).toHaveBeenCalledTimes(1));
    off();
  });

  it('ignores other chats and stale commands', async () => {
    const { sched, off } = await begin(mkRun());
    updates.push(upd(30, '/pause', 777), upd(31, '/pause', 42, Math.floor(nowMs / 1000) - 3600), upd(32, '/status'));
    await vi.waitFor(() => expect(methods('sendMessage').some((c) => c.params.text.includes('State:') && c.params.chat_id === '42')).toBe(true));
    expect(sched.pause).not.toHaveBeenCalled();
    off();
  });

  it('/status replies with progress and /list sends the remaining usernames', async () => {
    const { off } = await begin(mkRun({ done: 1 }));
    updates.push(upd(40, '/status'), upd(41, '/list'));
    await vi.waitFor(() => expect(methods('sendDocument').some((c) => nameOf(c).startsWith('remaining'))).toBe(true));
    const doc = methods('sendDocument').find((c) => nameOf(c).startsWith('remaining'))!;
    expect(await (doc.form!.get('document') as File).text()).toContain('user0');
    off();
  });

  it('keeps answering commands after the run is done, and /live starts a new live message', async () => {
    const { sched, off } = await begin(mkRun());
    bus.emit('run:state', mkRun({ status: 'stopped' }));
    await flush();
    const sent = methods('sendMessage').length;
    sched.currentRun.mockResolvedValue(undefined);
    updates.push(upd(50, '/live'));
    await vi.waitFor(() => expect(methods('sendMessage').length).toBeGreaterThan(sent));
    expect(String(methods('sendMessage').at(-1)!.params.text)).toMatch(/<b>Scan<\/b>/);
    off();
  });

  it('registers the bot commands', async () => {
    const { off } = await begin(mkRun());
    await vi.waitFor(() => expect(methods('setMyCommands')).toHaveLength(1));
    expect(methods('setMyCommands')[0].params.commands.map((c: { command: string }) => c.command)).toContain('live');
    off();
  });
});

describe('unreachable telegram', () => {
  it('raises one info alert and keeps quiet', async () => {
    handlers.sendMessage = () => {
      throw new Error('network error');
    };
    const seen: string[] = [];
    const un = bus.on('alert', (a) => seen.push(a.title));
    const off = attachTelegram(fakeScheduler(undefined));
    bus.emit('alert', { level: 'error', title: 'one', body: '' });
    bus.emit('alert', { level: 'error', title: 'two', body: '' });
    await vi.waitFor(() => expect(methods('sendMessage').length).toBeGreaterThanOrEqual(8));
    await flush();
    expect(seen.filter((t) => /unreachable/i.test(t))).toHaveLength(1);
    un();
    off();
  });
});
