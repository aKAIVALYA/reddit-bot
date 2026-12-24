import { reddit, redis } from '@devvit/web/server';
import subreddits from './data/subreddits.json';
import { ask } from './ai.js';
import { MATCH, PRODUCTS, RANK } from './prompts.js';
import { blankLead, connect, sendLead } from './telegram.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SCAN_EVERY = 6 * HOUR; // keep in step with the scan cron in devvit.json
const FEED_SIZE = 25; // subreddits joined into one feed
const FEED_MAX = 1000; // Reddit does not list more than this
const BATCH = 40; // posts per AI call
const QUEUE_MAX = 2500; // one scan at most, about an hour of AI work
const LEADS_MAX = 500; // ponytail: all leads sit in one hash, add a sorted-set index if 500 is too few
const MIN_SCORE = 50; // raise it if you get too many weak leads
const TIDY_SIZE = 30;
const FEED_KEEP = 4000; // posts of the last 24 hours kept for the dashboard, titles only

const usualProducts = new Map(subreddits.map((s) => [s.name.toLowerCase(), s.products]));
const feeds = [];
for (let i = 0; i < subreddits.length; i += FEED_SIZE) {
  feeds.push(subreddits.slice(i, i + FEED_SIZE).map((s) => s.name));
}

const readFeedList = async () => JSON.parse((await redis.get('feed')) ?? '[]');
const saveFeedList = (posts) =>
  redis.set('feed', JSON.stringify(posts), { expiration: new Date(Date.now() + DAY) });

const dayKey = (time) => new Date(time).toISOString().slice(0, 10);
const byNewest = (a, b) => b.at - a.at;

async function readAll(key) {
  const rows = Object.entries(await redis.hGetAll(key));
  return rows.map(([id, json]) => ({ id, ...JSON.parse(json) })).sort(byNewest);
}

async function writeAll(key, items) {
  // Devvit Redis takes 5 MB per request, so write in parts.
  for (let i = 0; i < items.length; i += 500) {
    const part = items.slice(i, i + 500).map(({ id, ...rest }) => [id, JSON.stringify(rest)]);
    await redis.hSet(key, Object.fromEntries(part));
  }
}

const removeAll = async (key, items) => {
  if (items.length) await redis.hDel(key, items.map((item) => item.id));
};

/** Run one step alone, and note its time or its error for the dashboard. */
export async function runStep(name, step) {
  const lock = `lock:${name}`;
  const free = await redis.set(lock, '1', { nx: true, expiration: new Date(Date.now() + 30_000) });
  if (!free) return;
  let problem = '';
  try {
    await step();
  } catch (error) {
    problem = error.message;
    console.error(`${name} failed:`, problem);
  } finally {
    await redis.del(lock);
  }
  await redis.hSet('status', { [`${name}At`]: String(Date.now()), [`${name}Error`]: problem });
}

// ---------- 1. scan: every 6 hours ----------

/** Read page by page, newest first, back to the time of the last scan. */
async function newPosts(subredditName, since) {
  const posts = [];
  const listing = reddit.getNewPosts({ subredditName, limit: FEED_MAX, pageSize: 100 });
  for await (const post of listing) {
    if (post.createdAt.getTime() < since) break;
    posts.push(post);
  }
  return posts;
}

/** Newest posts of many subreddits in one feed ("a+b+c"). */
async function readFeed(names, since) {
  try {
    return await newPosts(names.join('+'), since);
  } catch (error) {
    // The joined feed was refused. Read its subreddits one by one.
    const some = await Promise.allSettled(names.map((name) => newPosts(name, since)));
    if (some.every((r) => r.status === 'rejected')) throw error;
    return some.flatMap((r) => r.value ?? []);
  }
}

export async function scan() {
  await redis.del('aiPause'); // a new scan is also a new try for the AI
  const now = Date.now();
  const last = Number((await redis.get('scannedTo')) ?? now - SCAN_EVERY);
  // Look back 10 minutes more, because Reddit can list a post late. Seen posts are skipped below.
  const since = Math.max(last - 600_000, now - DAY);

  const results = await Promise.allSettled(feeds.map((names) => readFeed(names, since)));
  const posts = results
    .flatMap((r) => r.value ?? [])
    .filter((p) => !p.nsfw && !p.stickied && !p.removedByCategory)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, QUEUE_MAX);

  const added = [];
  for (const [day, group] of Object.entries(Object.groupBy(posts, (p) => dayKey(p.createdAt)))) {
    const seenKey = `seen:${day}`;
    const seen = await redis.hMGet(seenKey, group.map((p) => p.id));
    const fresh = group.filter((_, i) => !seen[i]);
    if (!fresh.length) continue;

    // No username is stored anywhere, on purpose.
    const items = fresh.map((p) => ({
      id: p.id,
      title: p.title,
      body: (p.body ?? '').slice(0, 700),
      sub: p.subredditName,
      url: `https://www.reddit.com${p.permalink}`,
      at: p.createdAt.getTime(),
    }));
    await writeAll('queue', items);
    added.push(...items);
    await redis.hSet(seenKey, Object.fromEntries(fresh.map((p) => [p.id, '1'])));
    await redis.expire(seenKey, 2 * 86_400);
  }

  const titles = added.map(({ body: _body, ...post }) => post);
  const feed = [...titles, ...(await readFeedList())].filter((p) => now - p.at < DAY);
  await saveFeedList(feed.sort(byNewest).slice(0, FEED_KEEP));
  console.log(`scan: ${posts.length} posts read, ${added.length} new`);

  const bad = results.find((r) => r.status === 'rejected');
  if (bad) throw bad.reason; // scannedTo stays, so the next scan reads this time again
  await redis.set('scannedTo', String(now));
}

// ---------- 2. match: every minute while posts wait, higher model ----------

export async function match() {
  const queue = await readAll('queue');
  await removeAll('queue', queue.slice(QUEUE_MAX));
  const batch = queue.slice(0, BATCH);
  if (!batch.length) return;
  const paused = await redis.get('aiPause');
  if (paused) throw new Error(paused);

  let answer;
  try {
    answer = await ask(
      'high',
      MATCH,
      batch.map(({ id, title, body, sub }) => ({
        id,
        subreddit: sub,
        usualProducts: usualProducts.get(sub.toLowerCase()),
        title,
        body,
      })),
    );
  } catch (error) {
    if (error.drop) await removeAll('queue', batch);
    if (error.pause) {
      const expiration = new Date(Date.now() + 10 * 60_000);
      await redis.set('aiPause', error.message, { expiration });
    }
    throw error;
  }

  // Trust nothing the model invents: the id must be ours, the product must be real.
  const posts = new Map(batch.map((p) => [p.id, p]));
  const leads = answer
    .filter((a) => posts.has(a.id) && PRODUCTS.includes(a.product) && a.score >= MIN_SCORE)
    .map((a) => {
      const { body: _body, ...post } = posts.get(a.id);
      return {
        ...post,
        product: a.product,
        topic: String(a.topic),
        why: String(a.why),
        score: Math.min(100, a.score),
      };
    });

  console.log(`match: ${batch.length} posts checked, ${leads.length} leads`);

  if (leads.length) {
    await writeAll('leads', leads);
    await redis.set('newLeads', '1');
  }
  await removeAll('queue', batch);
}

// ---------- 3. rank and notify: once per scan, when all posts are read, lower model ----------

async function pickTop() {
  const recent = (await readAll('leads')).filter((l) => Date.now() - l.at < DAY).slice(0, 60);
  let ids = recent.toSorted((a, b) => b.score - a.score).map((l) => l.id);
  if (recent.length > 5) {
    const answer = await ask(
      'low',
      RANK,
      recent.map(({ url: _url, at, ...lead }) => ({
        ...lead,
        ageHours: Math.round((Date.now() - at) / HOUR),
      })),
    );
    const picked = [...new Set(answer)].filter((id) => ids.includes(id));
    if (picked.length) ids = picked; // else keep the order by score, so the top 5 is never empty
  }
  await redis.set('top', JSON.stringify(ids.slice(0, 5)));
}

async function notify() {
  const ids = JSON.parse((await redis.get('top')) ?? '[]');
  if (!ids.length) return;
  const [rows, sent] = await Promise.all([redis.hMGet('leads', ids), redis.hMGet('telegram', ids)]);
  for (const [i, id] of ids.entries()) {
    if (!rows[i] || sent[i]) continue;
    const messageId = await sendLead(JSON.parse(rows[i]));
    if (messageId) await redis.hSet('telegram', { [id]: String(messageId) });
  }
}

export async function rank() {
  const reading = await redis.hLen('queue'); // the higher model is not done yet
  if (!reading && (await redis.get('newLeads'))) {
    await redis.del('newLeads');
    try {
      await pickTop();
    } catch (error) {
      await redis.set('newLeads', '1'); // try again next minute
      throw error;
    }
  }
  await connect(); // each minute, so Telegram links soon after Start is pressed
  if (!reading) await notify();
}

// ---------- 4. tidy: every 10 minutes ----------

/** Reddit rule: when a post is deleted there, it must go here and in Telegram too. */
export async function tidy() {
  const leads = await readAll('leads');
  const gone = leads.filter((l, i) => i >= LEADS_MAX || Date.now() - l.at > 30 * DAY);

  const start = Math.floor(Date.now() / 600_000) * TIDY_SIZE;
  const size = Math.min(TIDY_SIZE, leads.length);
  const check = Array.from({ length: size }, (_, i) => leads[(start + i) % leads.length]);
  await Promise.allSettled(
    check.map(async (lead) => {
      const post = await reddit.getPostById(lead.id).catch((error) => {
        if (/^no post/.test(error.message)) return null; // Devvit's text for "not there"
        throw error;
      });
      if (!post || post.removedByCategory || post.authorName === '[deleted]') gone.push(lead);
    }),
  );
  if (!gone.length) return;

  const messages = await redis.hMGet('telegram', gone.map((l) => l.id));
  await Promise.allSettled(messages.filter(Boolean).map(blankLead));
  const goneIds = new Set(gone.map((l) => l.id));
  await saveFeedList((await readFeedList()).filter((p) => !goneIds.has(p.id)));
  await removeAll('leads', gone);
  await removeAll('telegram', gone);
}

// ---------- dashboard ----------

const BARS = 48; // half hours in a day

export async function dashboard() {
  const [leads, top, status, queueIds, feed] = await Promise.all([
    readAll('leads'),
    redis.get('top'),
    redis.hGetAll('status'),
    redis.hKeys('queue'),
    readFeedList(),
  ]);
  const byId = new Map(leads.map((l) => [l.id, l]));
  const waiting = new Set(queueIds);
  const start = Date.now() - DAY;
  const day = feed.filter((p) => p.at > start);

  // One [posts read, leads] pair per half hour, oldest first.
  const bars = Array.from({ length: BARS }, () => [0, 0]);
  for (const post of day) {
    const bar = bars[Math.min(BARS - 1, Math.floor(((post.at - start) / DAY) * BARS))];
    bar[0] += 1;
    if (byId.has(post.id)) bar[1] += 1;
  }

  const stateOf = (id) => {
    if (byId.has(id)) return 'lead';
    return waiting.has(id) ? 'waiting' : 'skipped';
  };
  return {
    top: JSON.parse(top ?? '[]')
      .map((id) => byId.get(id))
      .filter((l) => l && l.at > start),
    leads: leads.slice(0, 100),
    incoming: day.slice(0, 150).map((p) => ({ ...p, state: stateOf(p.id) })),
    bars,
    read: day.length,
    matched: day.filter((p) => byId.has(p.id)).length,
    waiting: waiting.size,
    lastScan: Number(status.scanAt ?? 0),
    errors: ['scan', 'match', 'rank', 'tidy'].map((s) => status[`${s}Error`]).filter(Boolean),
    subreddits: subreddits.length,
  };
}
