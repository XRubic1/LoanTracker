/** One question to the language model (secrets: AI_API_KEY, AI_PROVIDER 'openai' | 'anthropic', AI_MODEL). Answers JSON text. */

export interface Answer {
  text: string;
  model: string;
  input: number;
  output: number;
}

/** The request again after a pause when the service says it is busy or over its tokens per minute. */
async function send(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, init);
    if ((res.status !== 429 && res.status !== 529) || attempt === 4) return res;
    const asked = Number(res.headers.get('retry-after'));
    await res.body?.cancel();
    await new Promise((done) => setTimeout(done, Math.min(20_000, asked > 0 ? asked * 1000 : attempt * 5000)));
  }
}

/**
 * `images`: JPEG pages as base64, for the model to look at.
 * `stronger`: the reading that needs a better model (a bill of lading seen as a picture, the rate con double-check). It
 * uses the same AI_API_KEY and AI_PROVIDER as everything else, with AI_BOL_MODEL as its model when that is set (default
 * gpt-4o for OpenAI, claude-sonnet-5-5 for Anthropic).
 */
export async function ask(system: string, user: string, maxTokens = 700, images: string[] = [], stronger = false, chosen = ''): Promise<Answer> {
  // A model picked in the app decides the service; otherwise the secrets do.
  const set = (Deno.env.get('AI_PROVIDER') ?? 'openai').toLowerCase();
  const provider = chosen ? (chosen.startsWith('claude-') ? 'anthropic' : 'openai') : set;
  const own = Deno.env.get(provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY');
  const key = own ?? (provider === set ? Deno.env.get('AI_API_KEY') : undefined);
  if (!key) throw new Error(`The AI key is not set up (supabase secrets set ${provider === set ? 'AI_API_KEY' : provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'}).`);
  if (provider === 'anthropic') {
    const model = chosen || (stronger ? (Deno.env.get('AI_BOL_MODEL') ?? 'claude-sonnet-5-5') : (Deno.env.get('AI_MODEL') ?? 'claude-haiku-5-5'));
    const res = await send('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        system,
        messages: [
          {
            role: 'user',
            content: [...images.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } })), { type: 'text', text: user }],
          },
        ],
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message ?? 'The AI service refused the request.');
    // A model that thinks first answers in a later block.
    const said = (data?.content as { type: string; text?: string }[] | undefined)?.find((c) => c.type === 'text');
    return { text: String(said?.text ?? ''), model, input: Number(data?.usage?.input_tokens ?? 0), output: Number(data?.usage?.output_tokens ?? 0) };
  }
  const model = chosen || (stronger ? (Deno.env.get('AI_BOL_MODEL') ?? 'gpt-4o') : (Deno.env.get('AI_MODEL') ?? 'gpt-4o-mini'));
  // Reasoning models (o-series, gpt-5) take no temperature; every current model takes max_completion_tokens.
  const reasoning = /^(o\d|gpt-5)/.test(model);
  const res = await send('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      ...(stronger || chosen ? { max_completion_tokens: reasoning ? maxTokens * 4 : maxTokens } : { max_tokens: maxTokens }),
      ...(reasoning ? {} : { temperature: 0 }),
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        {
          role: 'user',
          content: images.length
            ? [{ type: 'text', text: user }, ...images.map((data) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${data}`, ...(stronger ? { detail: 'high' } : {}) } }))]
            : user,
        },
      ],
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message ?? 'The AI service refused the request.');
  return { text: String(data?.choices?.[0]?.message?.content ?? ''), model, input: Number(data?.usage?.prompt_tokens ?? 0), output: Number(data?.usage?.completion_tokens ?? 0) };
}
