import { settings } from '@devvit/web/server';

const esc = (text) =>
  String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Call a Telegram bot method. Returns null when Telegram is not set up yet. */
async function call(method, body) {
  const [token, chatId] = await Promise.all([
    settings.get('telegramToken'),
    settings.get('telegramChatId'),
  ]);
  if (!token || !chatId) return null;

  let answer;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({ chat_id: chatId, parse_mode: 'HTML', ...body }),
    });
    answer = await res.json();
  } catch {
    // Do not pass the raw error on: its text can hold the URL, and the URL holds the token.
    throw new Error('Telegram did not answer');
  }
  if (!answer.ok) throw new Error(`Telegram said: ${answer.description}`);
  return answer.result;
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
