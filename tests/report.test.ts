import { beforeEach, describe, expect, it } from 'vitest';
import { buildReportCsv, buildReportHtml } from '../src/report/report';
import { AppDB, db, setDb } from '../src/store/db';
import type { QueueItem, Run } from '../src/types';

const run = (over: Partial<Run> = {}): Run => ({
  id: 'r1',
  createdAt: Date.UTC(2026, 0, 5, 10),
  startedAt: Date.UTC(2026, 0, 5, 10),
  finishedAt: Date.UTC(2026, 0, 5, 12),
  type: 'remove_follower',
  isUndo: false,
  status: 'done',
  dryRun: false,
  total: 3,
  done: 2,
  failed: 1,
  skipped: 0,
  ...over,
});

const item = (n: number, over: Partial<QueueItem> = {}): QueueItem => ({
  id: `r1:${n}`,
  runId: 'r1',
  userId: String(n),
  username: `user${n}`,
  type: 'remove_follower',
  status: 'done',
  attempts: 1,
  seq: n,
  doneAt: Date.UTC(2026, 0, 5, 11),
  ...over,
});

beforeEach(() => setDb(new AppDB('test-' + Math.random())));

describe('report html', () => {
  it('renders rows, summary and the embedded data', async () => {
    await db.runs.put(run());
    await db.items.bulkPut([
      item(1, { picUrl: 'https://cdn.example/a.jpg', verified: true }),
      item(2),
      item(3, { status: 'failed', error: 'feedback_required' }),
    ]);
    const html = await buildReportHtml('r1');
    expect(html).toContain('https://www.instagram.com/user1/');
    expect(html).toContain('feedback_required');
    expect(html).toContain("Follow them (they won't be re-added as your follower)".replace("'", "'"));
    expect(html).toContain('https://cdn.example/a.jpg');
    expect((html.match(/<tr data-st/g) ?? []).length).toBe(3);
    const m = html.match(/<script type="application\/json" id="icn-data">([\s\S]*?)<\/script>/);
    const data = JSON.parse(m![1]);
    expect(data.items).toHaveLength(3);
    expect(data.app).toBe('insta-clean-nobs');
  });

  it('shows the dry run badge and no undo action for dry runs', async () => {
    await db.runs.put(run({ dryRun: true }));
    await db.items.put(item(1));
    const html = await buildReportHtml('r1');
    expect(html).toContain('DRY RUN');
    expect(html).toContain('nothing was changed');
  });

  it('escapes hostile usernames and cannot be broken out of the data script', async () => {
    await db.runs.put(run());
    await db.items.put(item(1, { username: '<script>alert(1)</script>', error: '</script><b>x' }));
    const html = await buildReportHtml('r1');
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html.match(/<\/script>/g)!.length).toBe(2);
  });

  it('ignores non-http avatar urls', async () => {
    await db.runs.put(run());
    await db.items.put(item(1, { picUrl: 'javascript:alert(1)' }));
    expect(await buildReportHtml('r1')).not.toContain('src="javascript');
  });

  it('covers all runs when no id is given', async () => {
    await db.runs.bulkPut([run(), run({ id: 'r2', createdAt: Date.UTC(2026, 0, 6) })]);
    await db.items.bulkPut([item(1), item(2, { id: 'r2:2', runId: 'r2' })]);
    const html = await buildReportHtml();
    expect((html.match(/<tr data-st/g) ?? []).length).toBe(2);
  });
});

describe('report csv', () => {
  it('starts with a BOM, escapes quotes, commas and newlines', async () => {
    await db.runs.put(run());
    await db.items.put(item(1, { status: 'failed', error: 'bad, "quoted"\nline' }));
    const csv = await buildReportCsv('r1');
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('"bad, ""quoted""\nline"');
    expect(csv.split('\r\n')[0]).toContain('username');
  });

  it('neutralises formula cells', async () => {
    await db.runs.put(run());
    await db.items.put(item(1, { error: '=HYPERLINK("x")' }));
    expect(await buildReportCsv('r1')).toContain(`"'=HYPERLINK(""x"")"`);
  });
});
