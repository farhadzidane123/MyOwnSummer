/**
 * Anchor — Vercel function adapter for the stateless LLM streaming proxy.
 *
 * Vercel serves api/breakdown.ts at /api/breakdown on the Node runtime
 * (version pinned via .nvmrc) with web-standard Request/Response, so this
 * is a thin wrapper: all validation, prompt building, and hardening live in
 * shared/breakdownCore.ts (the single source of truth, also used by the
 * Cloudflare Pages adapter in functions/api/breakdown.ts).
 *
 * Env vars (set in Vercel project settings, never committed):
 *   LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, ALLOWED_ORIGINS
 */

import { handleBreakdownPost } from '../shared/breakdownCore';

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
