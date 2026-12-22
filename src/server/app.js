import express from 'express';
import { context, createServer, getServerPort, reddit } from '@devvit/web/server';
import { dashboard, match, rank, runStep, scan, tidy } from './radar.js';
import { sendTest } from './telegram.js';

const app = express();
app.use(express.json());

// Devvit's scheduler calls these. The times are in devvit.json.
for (const [name, step] of Object.entries({ scan, match, rank, tidy })) {
  app.post(`/internal/task/${name}`, async (_req, res) => {
    await runStep(name, step);
    res.json({});
  });
}

// Subreddit menu, moderators only.
app.post('/internal/menu/open', async (_req, res) => {
  const post = await reddit.submitCustomPost({ title: 'Lead Radar' });
  res.json({ navigateTo: `https://www.reddit.com${post.permalink}` });
});

// The timer runs every 6 hours. This starts a scan right away.
app.post('/internal/menu/scan-now', async (_req, res) => {
  await runStep('scan', scan);
  const { waiting, errors } = await dashboard();
  res.json({ showToast: errors[0] ?? `Scan done. ${waiting} posts wait for the AI.` });
});

app.post('/internal/menu/test-telegram', async (_req, res) => {
  const text = await sendTest()
    .then((sent) => (sent ? 'Test alert sent' : 'Set telegramToken and the chat id first'))
    .catch((error) => error.message);
  res.json({ showToast: text });
});

// ponytail: read-only and open to anyone who can see the post. Add the auth check here.
app.get('/api/dashboard', async (_req, res) => res.json(await dashboard()));

// A scan costs AI money, so this one checks for a moderator already.
app.post('/api/scan', async (_req, res) => {
  const user = await reddit.getCurrentUser();
  const rights = await user?.getModPermissionsForSubreddit(context.subredditName);
  if (!rights?.length) return res.status(403).json({ message: 'Only moderators can start a scan.' });
  await runStep('scan', scan);
  res.json(await dashboard());
});

createServer(app).listen(getServerPort());
