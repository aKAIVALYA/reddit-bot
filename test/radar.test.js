import { createDevvitTest } from '@devvit/test/server/vitest';
import { reddit, redis } from '@devvit/web/server';
import { expect, vi } from 'vitest';
import { dashboard, match, rank, runStep, scan, tidy } from '../src/server/radar.js';

const test = createDevvitTest({
  settings: { aiKey: 'test-ai', telegramToken: 'test-bot', telegramChatId: '42', aiProvider: ['openai'] },
});

const post = (n, extra) => ({
  id: `t3_${n}`,
  title: `Post ${n} <b>`,
  body: 'text',
  subredditName: 'OSINT',
  permalink: `/r/OSINT/comments/${n}/x/`,
  createdAt: new Date(Date.now() - n * 1000),
  ...extra,
});
const feed = (posts) => ({
  async *[Symbol.asyncIterator]() {
    yield* posts;
  },
});
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const aiReply = (items) => reply({ choices: [{ message: { content: JSON.stringify({ items }) } }] });

/** Fake OpenAI and Telegram. The high model marks every post, plus one id it made up. */
function fakeNet(ai = {}) {
  const sent = [];
  const models = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).includes('telegram')) {
      sent.push({ method: String(url).split('/').pop(), ...body });
      return reply({ ok: true, result: { message_id: sent.length } });
    }
    models.push(body.model);
    const data = JSON.parse(body.messages[1].content);
    if (body.response_format.json_schema.name === 'related_posts') {
      if (ai.high) return ai.high();
      const items = data.map((p, i) => ({ id: p.id, product: 'pi-scout', topic: 'Links', why: 'Need <links>.', score: 60 + i }));
      return aiReply([...items, { id: 't3_fake', product: 'pi-scout', topic: 'x', why: 'x', score: 99 }]);
    }
    return aiReply(['t3_fake', ...data.map((l) => l.id).reverse()]);
  }));
  return { sent, models };
}

test('one post goes from Reddit to the dashboard and Telegram, once', async () => {
  const { sent, models } = fakeNet();
  const posts = [1, 2, 3, 4, 5, 6, 7].map((n) => post(n));
  const old = post(8, { createdAt: new Date(Date.now() - 2 * 86_400_000) });
  const feeds = vi.spyOn(reddit, 'getNewPosts').mockImplementation(({ subredditName }) =>
    feed(subredditName.startsWith('RealOrAI+') ? [post(9, { nsfw: true }), ...posts, old] : []),
  );

  await runStep('scan', scan);
  await runStep('scan', scan); // same posts again: no doubles
  expect(feeds).toHaveBeenCalledTimes(10); // 122 subreddits = 5 joined feeds per scan
  await runStep('rank', rank); // posts still wait: no top 5 yet
  expect(models).toEqual([]);
  await runStep('match', match);
  await runStep('match', match); // empty queue: no AI call
  await runStep('rank', rank);
  await runStep('rank', rank); // nothing new: no second alert

  const view = await dashboard();
  expect(view.errors).toEqual([]);
  expect([view.read, view.matched, view.waiting]).toEqual([7, 7, 0]);
  expect(view.bars.at(-1)).toEqual([7, 7]);
  expect(view.incoming.map((p) => p.state)).toEqual(Array(7).fill('lead'));
  expect(view.leads).toHaveLength(7);
  expect(view.top).toHaveLength(5);
  expect(models).toEqual(['gpt-6.1-sol', 'gpt-6-luna']);
  expect(sent).toHaveLength(5);
  expect(sent[0].text).toContain('&lt;links&gt;');
  expect(JSON.stringify(view)).not.toContain('"body"');
});

test('a deleted post leaves the dashboard, and its alert goes blank', async () => {
  const { sent } = fakeNet();
  vi.spyOn(reddit, 'getNewPosts').mockImplementation(({ subredditName }) =>
    feed(subredditName.startsWith('RealOrAI+') ? [post(1), post(2)] : []),
  );
  await scan();
  await match();
  await rank();
  vi.spyOn(reddit, 'getPostById').mockImplementation(async (id) =>
    id === 't3_1' ? post(1, { removedByCategory: 'deleted' }) : post(2),
  );
  await tidy();
  const view = await dashboard();
  expect(view.leads.map((l) => l.id)).toEqual(['t3_2']);
  expect(view.incoming.map((p) => p.id)).toEqual(['t3_2']);
  expect(sent.at(-1).method).toBe('editMessageText');
});

test('AI down keeps posts, a bad answer drops them, errors show up', async () => {
  let answer = () => reply({ error: 'busy' }, 503);
  fakeNet({ high: () => answer() });
  vi.spyOn(reddit, 'getNewPosts').mockImplementation(({ subredditName }) =>
    feed(subredditName.startsWith('RealOrAI+') ? [post(1)] : []),
  );
  await scan();
  await runStep('match', match);
  expect((await dashboard()).errors[0]).toContain('503');
  expect((await dashboard()).incoming[0].state).toBe('waiting');

  answer = () => reply({ choices: [{ message: { content: 'not json' } }] });
  await runStep('match', match);
  expect((await dashboard()).errors[0]).toContain('not valid JSON');
  expect((await dashboard()).incoming[0].state).toBe('skipped');

  answer = () => { throw new Error('must not be called'); };
  await runStep('match', match);
  expect((await dashboard()).errors).toEqual([]);
});

test('if joined feeds are refused, it reads single subreddits', async () => {
  fakeNet();
  vi.spyOn(reddit, 'getNewPosts').mockImplementation(({ subredditName }) => ({
    async *[Symbol.asyncIterator]() {
      if (subredditName.includes('+')) throw new Error('403');
      yield post(1, { id: `t3_${subredditName}`, subredditName });
    },
  }));
  await scan();
  expect((await dashboard()).read).toBe(122);
});

test('each scan reads back to the last good scan, not only the newest page', async () => {
  const { sent, models } = fakeNet();
  const hour = 3_600_000;
  const start = Date.now();
  const many = Array.from({ length: 700 }, (_, i) =>
    post(i + 1, { createdAt: new Date(start - i * 60_000), body: 'x'.repeat(700) }),
  );
  let broken = false;
  vi.spyOn(reddit, 'getNewPosts').mockImplementation(({ subredditName, limit }) => {
    if (broken) throw new Error('down');
    return feed(subredditName.startsWith('RealOrAI+') ? many.slice(0, limit) : []);
  });

  await scan(); // first scan: 6 hours and 10 minutes of posts, one a minute
  expect((await dashboard()).waiting).toBeGreaterThanOrEqual(370);
  expect((await dashboard()).waiting).toBeLessThanOrEqual(371);

  await match(); // 40 read, the rest wait
  await rank();
  expect(models).toEqual(['gpt-6.1-sol']); // no top 5 and no alert before all posts are read
  expect(sent).toHaveLength(0);

  const mark = await redis.get('scannedTo');
  broken = true;
  await expect(scan()).rejects.toThrow('down');
  expect(await redis.get('scannedTo')).toBe(mark); // a failed scan does not skip time

  broken = false;
  await redis.set('scannedTo', String(start - 9 * hour));
  await scan(); // missed runs: reads the gap too
  expect((await dashboard()).waiting).toBeGreaterThanOrEqual(510); // 550 posts, minus the 40 already read
});
