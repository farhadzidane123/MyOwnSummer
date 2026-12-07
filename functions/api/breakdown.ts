/**
 * Anchor — Cloudflare Pages Function adapter for the stateless LLM streaming
 * proxy (served at /api/breakdown by the functions/api/breakdown.ts path).
 *
 * All validation, prompt building, and hardening live in
 * shared/breakdownCore.ts (the single source of truth, also used by the
 * Vercel adapter in api/breakdown.ts).
 *
 * Secrets — set with:
 *   npx wrangler pages secret put LLM_BASE_URL --project-name anchor
 *   npx wrangler pages secret put LLM_API_KEY --project-name anchor
 *   npx wrangler pages secret put LLM_MODEL --project-name anchor
 * Or put LLM_MODEL in [vars] in wrangler.toml.
 */

import { handleBreakdownPost, type ProxyEnv } from '../../shared/breakdownCore';

export const onRequestPost: PagesFunction<ProxyEnv> = async ({ request, env }) =>
  handleBreakdownPost(request, env);
