import { redis, settings } from '@devvit/web/server';

const esc = (text) =>
  String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

async function request(token, method, body) {
  let answer;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify(body),
    });
    answer = await res.json();
  } catch {
    // Do not pass the raw error on: its text can hold the URL, and the URL holds the token.
    throw new Error('Telegram did not answer');
  }
  if (!answer.ok) throw new Error(`Telegram said: ${answer.description}`);
  return answer.result;
}

/**
 * Find who gets the alerts. Returns null when Telegram is not set up yet.
 * Telegram lets a bot write only to a person who pressed Start, and only by chat id.
 * So a username is looked up once among the people who wrote to the bot, then remembered.
 */
export async function connect() {
  const [savedToken, savedTo] = await Promise.all([
    settings.get('telegramToken'),
    settings.get('telegramTo'),
  ]);
  const token = savedToken?.trim();
  const to = savedTo?.trim().replace(/^@/, '').toLowerCase();
  if (!token || !to) return null;
  if (/^-?\d+$/.test(to)) return { token, chatId: to };

  const known = await redis.hGet('telegramChats', to);
  if (known) return { token, chatId: known };

  const updates = await request(token, 'getUpdates', {});
  const chat = updates
    .map((update) => update.message?.chat)
    .find((c) => c?.type === 'private' && c.username?.toLowerCase() === to);
  if (!chat) {
    const bot = await request(token, 'getMe', {});
    throw new Error(`Telegram: open t.me/${bot.username} as @${to} and press Start`);
  }

  const chatId = String(chat.id);
  await request(token, 'sendMessage', {
    chat_id: chatId,
    text: 'Lead Radar is connected. New leads come here.',
  });
  await redis.hSet('telegramChats', { [to]: chatId });
  console.log('telegram: connected');
  return { token, chatId };
}

async function call(method, body) {
  const chat = await connect();
  if (!chat) return null;
  return request(chat.token, method, { chat_id: chat.chatId, parse_mode: 'HTML', ...body });
}

/** Send one lead. Returns the Telegram message id, or null when not set up. */
export async function sendLead(lead) {
  const message = await call('sendMessage', {
    text: [
      `<b>${esc(lead.topic)}</b>`,
      `${esc(lead.product)} · r/${esc(lead.sub)} · score ${lead.score}`,
      '',
      esc(lead.title),
      '',
      `<i>${esc(lead.why)}</i>`,
    ].join('\n'),
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[{ text: 'Open post', url: lead.url }]] },
  });
  return message?.message_id ?? null;
}

/** Blank an old alert. Telegram stops deletes after 48 hours, but a bot can still edit its text. */
export const blankLead = (messageId) =>
  call('editMessageText', { message_id: Number(messageId), text: 'This post was removed from Reddit.' });

export const sendTest = () => call('sendMessage', { text: 'Lead Radar can reach this chat.' });
