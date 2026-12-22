import { settings } from '@devvit/web/server';

// Reddit lets Devvit apps call only OpenAI and Gemini.
const PROVIDERS = {
  gemini: {
    url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
    high: 'gemini-4-neon',
    low: 'gemini-3.5-flash-lite',
    headers: (key) => ({ 'x-goog-api-key': key }),
    body: (model, prompt, data) => ({
      model,
      system_instruction: prompt.system,
      input: data,
      store: false, // Google must not keep the posts
      generation_config: { thinking_level: 'low' },
      response_format: { type: 'text', mime_type: 'application/json', schema: prompt.schema },
    }),
    text: (answer) =>
      answer.steps
        .filter((step) => step.type === 'model_output')
        .flatMap((step) => step.content)
        .map((part) => part.text ?? '')
        .join(''),
  },
  openai: {
    url: 'https://api.openai.com/v1/chat/completions',
    high: 'gpt-6.1-sol',
    low: 'gpt-6-luna',
    headers: (key) => ({ Authorization: `Bearer ${key}` }),
    body: (model, prompt, data) => ({
      model,
      reasoning_effort: 'low',
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: data },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: prompt.name, strict: true, schema: prompt.schema },
      },
    }),
    text: (answer) => answer.choices[0].message.content,
  },
};

// drop: the answer is no use for these posts, so the caller skips them.
// pause: the key, credit or model name needs a fix, so the caller waits before the next try.
const fail = (message, flags = {}) =>
  Object.assign(new Error(message), { drop: false, pause: false, ...flags });

/** Ask the 'high' or 'low' model. Returns the `items` array from the JSON answer. */
export async function ask(tier, prompt, data) {
  const [key, provider, model] = await Promise.all([
    settings.get('aiKey'),
    settings.get('aiProvider'),
    settings.get(tier === 'high' ? 'modelHigh' : 'modelLow'),
  ]);
  if (!key) throw fail('AI key is missing. Run: npx devvit settings set aiKey');
  // A select setting can come back as an array.
  const ai = PROVIDERS[[provider].flat()[0]] ?? PROVIDERS.gemini;

  let res;
  try {
    res = await fetch(ai.url, {
      method: 'POST',
      headers: { ...ai.headers(key.trim()), 'Content-Type': 'application/json' },
      // Devvit kills a request at 30 s. Leave time to save.
      signal: AbortSignal.timeout(24_000),
      body: JSON.stringify(ai.body(model || ai[tier], prompt, JSON.stringify(data))),
    });
  } catch (error) {
    throw fail(`AI did not answer: ${error.message}`, {
      pause: /too many requests/i.test(error.message),
    });
  }

  if (!res.ok) {
    // Keep the posts: most of these are a key, credit or model name to fix.
    const body = await res.text();
    const reason = body.match(/"message":\s*"([^"]+)/)?.[1] ?? body;
    const safe = reason.replace(/(sk-|AQ\.|AIza)[\w*.-]+/g, '[key]').slice(0, 200);
    throw fail(`AI said ${res.status}: ${safe}`, { pause: res.status < 500 });
  }
  try {
    const { items } = JSON.parse(ai.text(await res.json()));
    if (Array.isArray(items)) return items;
  } catch {
    // falls through to the error below
  }
  throw fail('AI gave an answer that is not valid JSON', { drop: true });
}
