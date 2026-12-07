/**
 * Anchor — Vercel Edge Function: photo-to-tasks.
 *
 * Mirrors api/breakdown.ts's rules (via shared/breakdownCore guards):
 * origin allowlist, in-isolate rate limit, no storage, forwarded
 * cancellation, and a token cap. Sends the image as a base64 data URL
 * to the vision-capable model with the fixed prompt "list every concrete
 * task visible in this image as a JSON array of strings".
 *
 * The image is NEVER persisted — it exists only inside this request's
 * body and the upstream model call, then it is gone.
 *
 * Env vars (shared with /api/breakdown, set in Vercel project settings):
 *   LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, ALLOWED_ORIGINS
 */

import { guardConfigured, guardOrigin, guardRateLimit, json, type ProxyEnv } from '../shared/breakdownCore';

// Edge runtime: Web-standard APIs only.
export const config = { runtime: 'edge' };

/** Data-URL payload cap: ~4.5MB of JSON body (client caps the image itself
 *  at 4MB post-compression; this guards the wire, not the quality). */
const MAX_BODY_CHARS = 6 * 1024 * 1024;
/** Token cap — image + short JSON array output. */
const MAX_TOKENS = 600;

interface ParseImageRequest {
  /** JPEG data URL (base64) from the client-side compressor. */
  image?: string;
}

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ error: 'method not allowed' }, 405);
  }

  const env: ProxyEnv = {
    LLM_BASE_URL: process.env.LLM_BASE_URL,
    LLM_API_KEY: process.env.LLM_API_KEY,
    LLM_MODEL: process.env.LLM_MODEL,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  };

  const originBlocked = guardOrigin(request, env);
  if (originBlocked) return originBlocked;

  const rateBlocked = guardRateLimit(request);
  if (rateBlocked) return rateBlocked;

  const baseUrl = (env.LLM_BASE_URL ?? '').replace(/\/+$/, '');
  const unconfigured = guardConfigured(env, baseUrl);
  if (unconfigured) return unconfigured;

  let body: ParseImageRequest;
  try {
    body = (await request.json()) as ParseImageRequest;
  } catch {
    return json({ error: 'invalid JSON body' }, 400);
  }
  if (typeof body.image !== 'string' || !body.image.startsWith('data:image/')) {
    return json({ error: 'image must be a data URL' }, 400);
  }
  if (body.image.length > MAX_BODY_CHARS) {
    return json({ error: 'image payload too large' }, 413);
  }

  // Fixed server-side prompt — the client never controls instruction text.
  const upstream = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.LLM_API_KEY}`,
    },
    body: JSON.stringify({
      model: env.LLM_MODEL ?? 'gpt-4o-mini',
      stream: false,
      temperature: 0,
      max_tokens: MAX_TOKENS,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'list every concrete task visible in this image as a JSON array of strings',
            },
            { type: 'image_url', image_url: { url: body.image } },
          ],
        },
      ],
    }),
    // Forwarded cancellation: an abandoned upload cancels the upstream call.
    signal: request.signal,
  }).catch((err: unknown) => {
    if (err instanceof Error && err.name === 'AbortError') return null;
    return undefined;
  });

  if (upstream === null) return json({ error: 'client cancelled' }, 499);
  if (upstream === undefined || !upstream.ok) {
    return json({ error: 'upstream failed' }, 502);
  }

  try {
    const data = (await upstream.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = data.choices?.[0]?.message?.content ?? '';
    return json({ raw }, 200);
  } catch {
    return json({ error: 'unparseable upstream response' }, 502);
  }
}
