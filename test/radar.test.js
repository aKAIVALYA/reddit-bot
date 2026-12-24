import { createDevvitTest } from '@devvit/test/server/vitest';
import { reddit, redis } from '@devvit/web/server';
import { expect, vi } from 'vitest';
import { ask } from '../src/server/ai.js';
import examples from '../src/server/data/examples.json';
import { MATCH, PRODUCTS } from '../src/server/prompts.js';
import { dashboard, match, rank, runStep, scan, tidy } from '../src/server/radar.js';

const test = createDevvitTest({
  settings: { aiKey: 'test-ai', telegramToken: 'test-bot', telegramTo: '42', aiProvider: ['openai'] },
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

const gemini = createDevvitTest({ settings: { aiKey: ' AQ.test-key ' } });

gemini('Gemini is the default, and a refused key never shows or drops posts', async () => {
  let call;
  let answer = reply({
    steps: [
      { type: 'thought' },
      { type: 'model_output', content: [{ type: 'text', text: '{"items":["a"]}' }] },
    ],
  });
  vi.stubGlobal('fetch', async (url, init) => {
    call = { url, headers: init.headers, body: JSON.parse(init.body) };
    return answer;
  });
  expect(await ask('high', MATCH, [{ id: 'a' }])).toEqual(['a']);
  expect(call.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
  expect(call.headers['x-goog-api-key']).toBe('AQ.test-key');
  expect(call.headers.Authorization).toBeUndefined();
  expect(call.body).toMatchObject({ model: 'gemini-4-neon', store: false, input: '[{"id":"a"}]' });

  answer = reply({ error: { message: 'Bad key AQ.test-key here' } }, 400);
  const error = await ask('high', MATCH, []).catch((e) => e);
  expect(error.message).toBe('AI said 400: Bad key [key] here');
  expect(error.drop).toBe(false);
});

const byName = createDevvitTest({ settings: { telegramToken: 'test-bot', telegramTo: '@Some_User' } });

byName('a Telegram username connects after Start is pressed, once, and only that person', async () => {
  const sent = [];
  let updates = [{ message: { chat: { id: 7, type: 'private', username: 'stranger' } } }];
  vi.stubGlobal('fetch', async (url, init) => {
    if (String(url).endsWith('getUpdates')) return reply({ ok: true, result: updates });
    if (String(url).endsWith('getMe')) return reply({ ok: true, result: { username: 'my_bot' } });
    sent.push(JSON.parse(init.body));
    return reply({ ok: true, result: { message_id: 1 } });
  });

  await runStep('rank', rank);
  expect((await dashboard()).errors).toEqual(['Telegram: open t.me/my_bot as @some_user and press Start']);
  expect(sent).toEqual([]);

  updates = [...updates, { my_chat_member: {} }, { message: { chat: { id: 99, type: 'private', username: 'some_user' } } }];
  await runStep('rank', rank);
  await runStep('rank', rank);
  expect((await dashboard()).errors).toEqual([]);
  expect(sent.map((m) => m.chat_id)).toEqual(['99']);
});

test('no credit: the AI waits 10 minutes, keeps the posts, and a new scan tries again', async () => {
  const high = vi.fn(() => reply({ error: { message: 'Free Tier limit' } }, 429));
  fakeNet({ high });
  vi.spyOn(reddit, 'getNewPosts').mockImplementation(({ subredditName }) =>
    feed(subredditName.startsWith('RealOrAI+') ? [post(1)] : []),
  );
  await scan();
  await runStep('match', match);
  await runStep('match', match);
  expect(high).toHaveBeenCalledTimes(1);
  expect((await dashboard()).errors).toEqual(['AI said 429: Free Tier limit']);
  expect((await dashboard()).waiting).toBe(1);
  await scan();
  await runStep('match', match);
  expect(high).toHaveBeenCalledTimes(2);
});

test('the examples obey the rules in the prompt', () => {
  const words = (text) => text.split(' ').length;
  for (const { title, result } of examples.liked) {
    expect(Object.keys(result), title).toEqual(['why', 'topic', 'product', 'score']);
    expect(words(result.why), title).toBeLessThanOrEqual(25);
    expect(words(result.topic), title).toBeLessThanOrEqual(5);
    expect(result.score, title).toBeGreaterThanOrEqual(50);
  }
  expect(new Set(examples.liked.map((e) => e.result.product))).toEqual(new Set(PRODUCTS));
  for (const name of PRODUCTS) expect(MATCH.system).toContain(`<product name="${name}">`);
  expect(MATCH.system).not.toMatch(/undefined|\[object/);
});
