/**
 * Anchor - Vercel Edge Function for the stateless LLM streaming proxy.
 *
 * Vercel serves api/breakdown.ts at /api/breakdown on the EDGE runtime
 * (see vercel.json; also declared via the config export) with
 * web-standard Request/Response, so this is a thin adapter: all
 * validation, prompt building, and hardening live in
 * shared/breakdownCore.ts (the single source of truth).
 *
 * Edge portability: no Node-only APIs are used. Env vars are injected by
 * Vercel at deploy time (secrets included) and read via process.env.
 *
 * Env vars (set in Vercel project settings, never committed):
 *   LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, ALLOWED_ORIGINS
 */

import { handleBreakdownPost } from '../shared/breakdownCore';

// Edge runtime: Web-standard APIs only.
export const config = { runtime: 'edge' };

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json', Allow: 'POST' },
    });
  }
  return handleBreakdownPost(request, {
    LLM_BASE_URL: process.env.LLM_BASE_URL,
    LLM_API_KEY: process.env.LLM_API_KEY,
    LLM_MODEL: process.env.LLM_MODEL,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  });
}
