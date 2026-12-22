import { settings } from '@devvit/web/server';

// Reddit lets Devvit apps call only OpenAI and Gemini. Both speak the same chat format.
const PROVIDERS = {
  openai: {
    url: 'https://api.openai.com/v1/chat/completions',
    high: 'gpt-6.1-sol',
    low: 'gpt-6-luna',
  },
  gemini: {
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    high: 'gemini-4-argon',
    low: 'gemini-3.5-flash-lite',
  },
};

// `drop` marks errors that will repeat for the same posts, so the caller can skip them.
const fail = (message, drop = false) => Object.assign(new Error(message), { drop });

/** Ask the 'high' or 'low' model. Returns the `items` array from the JSON answer. */
export async function ask(tier, prompt, data) {
  const [key, provider, model] = await Promise.all([
    settings.get('aiKey'),
    settings.get('aiProvider'),
    settings.get(tier === 'high' ? 'modelHigh' : 'modelLow'),
  ]);
  if (!key) throw fail('AI key is missing. Run: npx devvit settings set aiKey');
  // A select setting can come back as an array.
  const ai = PROVIDERS[[provider].flat()[0]] ?? PROVIDERS.openai;

  let res;
  try {
    res = await fetch(ai.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      // Devvit kills a request at 30 s. Leave time to save.
      signal: AbortSignal.timeout(24_000),
      body: JSON.stringify({
        model: model || ai[tier],
        reasoning_effort: 'low',
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: JSON.stringify(data) },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: prompt.name, strict: true, schema: prompt.schema },
        },
      }),
    });
  } catch (error) {
    throw fail(`AI did not answer: ${error.message}`);
  }

  if (res.status === 401) throw fail('AI key was refused. Set a new aiKey.');
  if (!res.ok) {
    const text = (await res.text()).slice(0, 200);
    throw fail(`AI said ${res.status}: ${text}`, res.status === 400);
  }
  try {
    const { items } = JSON.parse((await res.json()).choices[0].message.content);
    if (Array.isArray(items)) return items;
  } catch {
    // falls through to the error below
  }
  throw fail('AI gave an answer that is not valid JSON', true);
}
