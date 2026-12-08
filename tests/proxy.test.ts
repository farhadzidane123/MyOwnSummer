/**
 * Tests for the shared proxy core + host adapters (Vercel/Cloudflare).
 * Runs the handlers directly with web-standard Requests — no network.
 */
import { describe, expect, it } from 'vitest';
import handler from '../api/breakdown';
import { handleBreakdownPost } from '../shared/breakdownCore';

const CONFIGURED_ENV = {
  LLM_BASE_URL: 'https://llm.example.test/v1',
  LLM_API_KEY: 'sk-test',
  LLM_MODEL: 'gpt-4o-mini',
};

const ALLOWED_ORIGIN = 'http://localhost:5173';

function post(body: unknown, origin = ALLOWED_ORIGIN): Request {
  return new Request('http://localhost/api/breakdown', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(origin ? { Origin: origin } : {}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('shared proxy core', () => {
  it('rejects disallowed origins with 403', async () => {
    const res = await handleBreakdownPost(post({ taskText: 'x' }, 'https://evil.example'), CONFIGURED_ENV);
    expect(res.status).toBe(403);
  });

  it('rejects missing/empty taskText with 400', async () => {
    const res = await handleBreakdownPost(post({ taskText: '   ' }), CONFIGURED_ENV);
    expect(res.status).toBe(400);
  });

  it('rejects invalid JSON body with 400', async () => {
    const res = await handleBreakdownPost(post('not json{'), CONFIGURED_ENV);
    expect(res.status).toBe(400);
  });

  it('caps taskText length with 413', async () => {
    const res = await handleBreakdownPost(post({ taskText: 'a'.repeat(501) }), CONFIGURED_ENV);
    expect(res.status).toBe(413);
  });

  it('returns 503 (not a crash) when LLM env is unconfigured', async () => {
    const res = await handleBreakdownPost(post({ taskText: 'write email' }), {});
    expect(res.status).toBe(503);
    expect((await res.json() as { error: string }).error).toBe('LLM proxy not configured');
  });

  it('rejects non-POST methods in the Vercel adapter with 405', async () => {
    const res = await handler(new Request('http://localhost/api/breakdown', { method: 'GET' }));
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });
});

describe('guardOrigin wildcard entries', () => {
  const WILDCARD_ENV = {
    ...CONFIGURED_ENV,
    ALLOWED_ORIGINS: 'https://my-own-summer.vercel.app,https://my-own-summer-*.vercel.app',
  };

  it('allows a Vercel preview URL matching the wildcard', async () => {
    const res = await handleBreakdownPost(
      post({ taskText: 'x' }, 'https://my-own-summer-git-feature.vercel.app'),
      WILDCARD_ENV,
    );
    expect(res.status).not.toBe(403);
  });

  it('still rejects origins outside the wildcard', async () => {
    const res = await handleBreakdownPost(
      post({ taskText: 'x' }, 'https://evil.vercel.app'),
      WILDCARD_ENV,
    );
    expect(res.status).toBe(403);
  });
});
