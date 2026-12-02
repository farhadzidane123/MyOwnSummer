/**
 * Anchor — stateless edge streaming proxy (Cloudflare Pages Function).
 *
 * Rules:
 * - Holds the LLM API key so it never ships to the client.
 * - Stores NOTHING: no logging of request bodies, no cookies, no sessions.
 * - Provider-agnostic via env vars: LLM_BASE_URL (OpenAI-compatible),
 *   LLM_API_KEY, LLM_MODEL. Works with ILMUcode or any compatible provider.
 */

export const config = { path: '/api/breakdown' };

interface Env {
  LLM_BASE_URL: string;
  LLM_API_KEY: string;
  LLM_MODEL: string;
}

interface BreakdownRequest {
  system?: string;
  user?: string;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  let body: BreakdownRequest;
  try {
    body = (await request.json()) as BreakdownRequest;
  } catch {
    return json({ error: 'invalid JSON body' }, 400);
  }

  if (typeof body.system !== 'string' || typeof body.user !== 'string') {
    return json({ error: 'system and user are required strings' }, 400);
  }

  const baseUrl = (env.LLM_BASE_URL ?? '').replace(/\/+$/, '');
  if (!baseUrl || !env.LLM_API_KEY) {
    // Misconfigured proxy behaves like an API failure: client shows fallback.
    return json({ error: 'LLM proxy not configured' }, 503);
  }

  const upstream = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.LLM_API_KEY}`,
    },
    body: JSON.stringify({
      model: env.LLM_MODEL ?? 'gpt-4o-mini',
      stream: true,
      temperature: 0.7,
      // Token cap: main cost control (business model section).
      max_tokens: 600,
      messages: [
        { role: 'system', content: body.system },
        { role: 'user', content: body.user },
      ],
    }),
  });

  if (!upstream.ok || !upstream.body) {
    return json({ error: `upstream ${upstream.status}` }, 502);
  }

  // Pass the byte stream through untouched; nothing is stored.
  return new Response(upstream.body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
};

function json(data: unknown, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
