# Lead Radar

Lead Radar reads new public posts from a fixed list of subreddits and shows the ones where people discuss a problem that a pi-labs product solves. It is an internal tool for the pi-labs team. It only reads. It never posts, comments, votes or messages anyone.

## What it does

| Step | When | What happens |
| --- | --- | --- |
| Scan | every 6 hours | Reads all new posts of 122 subreddits since the last scan. Skips posts it has seen and NSFW posts. |
| Match | after a scan | The higher AI model reads the new posts, 40 a minute, and keeps the related ones, with product, topic, score and reason. |
| Top 5 | when all posts are read | The lower AI model picks the best 5 of the last 24 hours. A post that enters the top 5 is sent to Telegram once. |
| Tidy | every 10 minutes | Checks saved posts. If a post was deleted on Reddit, it is removed here and its Telegram alert is blanked. Everything is removed after 30 days. |

Alerts for a scan arrive together, once the AI has read every post. A full scan (2,500 posts) takes about an hour. Smaller ones are faster.

To change the timing, edit the `scan` cron in `devvit.json` and `SCAN_EVERY` in `src/server/radar.js`. Reddit's docs do not name the cron time zone. If it is UTC, scans start at 05:30, 11:30, 17:30 and 23:30 India time.

## Set up

You need Node.js 24.18 or newer, a Telegram bot token from @BotFather, and an OpenAI or Gemini API key. For Gemini, use a project with billing on: Google may use free-tier prompts to improve its products, and Reddit does not allow its data to be used that way.

1. Set `name` in `devvit.json` to your app name (it is `uuuuuuu434343` now).
2. In this folder run:

   ```
   npm install
   npx devvit login
   npm run dev
   ```

   The terminal prints a link to your private test subreddit. Leave it running.
3. In a second terminal, add the keys and your Telegram username:

   ```
   npx devvit settings set aiKey
   npx devvit settings set telegramToken
   npx devvit settings set telegramTo
   ```
4. Open your bot in Telegram and press **Start**. Within a minute or two it writes "Lead Radar is connected". For a group, use the group's chat id as `telegramTo`.
5. Gemini is the default. If your key is from OpenAI, pick OpenAI on `https://developers.reddit.com/r/<your-test-subreddit>/apps/<app-name>`.
6. In the subreddit menu (three dots) choose **Test Telegram alert**, then **Open Lead Radar**. In the dashboard press **Scan now** (moderators only).

The app keeps running on Reddit after you close the terminal.

## The dashboard

- Blue header: how many posts came in over the last 24 hours, per half hour. A white dot marks a lead.
- Leads: the top 5 first, then the rest. Filter by product.
- Incoming posts: every post the scan read, newest first, with its result: Waiting for AI, Lead, or No match. This works without an AI key too.

## Change what it looks for

All in `src/server/data`:

- `examples.json`: posts you like and do not like. This has the biggest effect on quality. The posts inside are invented samples, so replace them with your own wording.
- `products.json`: what each product does.
- `keywords.json`: hints for the AI.
- `subreddits.json`: where to look.

Too many weak leads? Raise `MIN_SCORE` in `src/server/radar.js`.

## Data

Saved in Devvit Redis: post id, title, subreddit, link, time, and the AI's topic, score and reason. The post text is held only until the AI has read it. For the incoming list, the titles of all posts read are held for 24 hours. Usernames are never saved.

## Fetch Domains

- `api.openai.com`: finds and ranks related posts, when OpenAI is chosen. Receives post id, title, subreddit and the first 700 characters of text.
- `generativelanguage.googleapis.com`: the same job, when Gemini is chosen.
- `api.telegram.org`: sends alerts to the team's own chat. Receives title, subreddit, link, and the AI's topic, score and reason.

## Before wider use

- Business use of Reddit data needs Reddit's written permission. Ask for it before you rely on this app.
- To install it outside your own test subreddit, the app must pass Reddit's review. That needs a privacy policy, terms, and a login check on `/api/dashboard` (marked in `src/server/app.js`).

## For developers

`npm test` runs the whole flow against Reddit's own test kit, with fake Reddit posts, AI and Telegram. `.ua/domain-graph.json` is a map of the flow. Open it with `/understand-dashboard`.
