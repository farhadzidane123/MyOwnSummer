/**
 * Anchor — shared, stateless LLM streaming proxy core.
 *
 * Runtime-agnostic: takes a web-standard Request plus a plain env object and
 * returns a web-standard Response. Thin adapters wire it into the hosts:
 * - Cloudflare Pages: functions/api/breakdown.ts
 * - Vercel:           api/breakdown.ts
 *
 * Rules:
 * - Holds the LLM API key so it never ships to the client.
 * - Stores NOTHING: no logging of request bodies, no cookies, no sessions.
 * - Provider-agnostic via env vars: LLM_BASE_URL (OpenAI-compatible),
 *   LLM_API_KEY, LLM_MODEL, ALLOWED_ORIGINS.
 */

export interface ProxyEnv {
  LLM_BASE_URL?: string;
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  /** Comma-separated origin allowlist; defaults to localhost dev origins. */
  ALLOWED_ORIGINS?: string;
}

/** Hard cap on task text length — bounds token cost per request. */
const MAX_TASK_TEXT_LENGTH = 500;

// ---------------------------------------------------------------------------
// Shared guards reused by both endpoints (breakdown + parse-image)
// ---------------------------------------------------------------------------

/** Origin allowlist check: 403 Response when the caller is not allowed.
 *  An entry ending in `*` (e.g. https://*.vercel.app) matches any origin
 *  under that domain prefix — used for Vercel preview deployments, whose
 *  URLs are per-branch and unknowable in advance. */
export function guardOrigin(request: Request, env: ProxyEnv): Response | null {
  const origin = request.headers.get('Origin') ?? request.headers.get('Referer') ?? '';
  const allowedOrigins = (env.ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const originOk =
    origin === '' || // non-browser clients (curl, wrangler) for ops testing
    allowedOrigins.some((allowed) => {
      // Wildcard entry, e.g. https://my-own-summer-*.vercel.app: match
      // any host under that domain (Vercel preview URLs are per-branch
      // and unknowable in advance). A single * splits into prefix+suffix.
      const star = allowed.indexOf('*');
      if (star !== -1) {
        const pre = allowed.slice(0, star);
        const post = allowed.slice(star + 1);
        return origin.startsWith(pre) && origin.endsWith(post) && origin.length >= pre.length + post.length;
      }
      return origin === allowed || origin.startsWith(`${allowed}/`);
    });
  return originOk ? null : json({ error: 'origin not allowed' }, 403);
}

/** In-isolate rate limit; 429 Response when over the cap. */
export function guardRateLimit(request: Request): Response | null {
  const origin = request.headers.get('Origin') ?? request.headers.get('Referer') ?? '';
  const clientKey = origin || (request.headers.get('CF-Connecting-IP') ?? 'unknown');
  return isRateLimited(clientKey) ? json({ error: 'rate limit exceeded, try again shortly' }, 429) : null;
}

/** Missing env config; 503 Response (client falls back gracefully). */
export function guardConfigured(env: ProxyEnv, baseUrl: string): Response | null {
  if (!baseUrl || !env.LLM_API_KEY) {
    return json({ error: 'LLM proxy not configured' }, 503);
  }
  return null;
}

interface BreakdownRequest {
  taskText?: string;
  /** 'breakdown' (default): stream steps. 'classify': non-streaming
   *  intent classification — single task / multiple tasks / task+project. */
  mode?: 'breakdown' | 'classify';
  /** Known project names for project-assignment detection (classify only). */
  projectNames?: string[];
  profile?: {
    timeEstimationMultiplier?: number;
    stallThreshold?: number;
    topLowEnergyBlocker?: string | null;
    bestTimeOfDay?: number | null;
  };
}

export async function handleBreakdownPost(request: Request, env: ProxyEnv): Promise<Response> {
  // 4.1: origin allowlist — only the deployed site (and localhost for
  // development) may call the proxy. Blocks cross-site key abuse.
  const originBlocked = guardOrigin(request, env);
  if (originBlocked) return originBlocked;

  let body: BreakdownRequest;
  try {
    body = (await request.json()) as BreakdownRequest;
  } catch {
    return json({ error: 'invalid JSON body' }, 400);
  }

  // 4.1: request length cap — bound cost per call.
  if (typeof body.taskText !== 'string' || body.taskText.trim().length === 0) {
    return json({ error: 'taskText is a required string' }, 400);
  }
  if (body.taskText.length > MAX_TASK_TEXT_LENGTH) {
    return json({ error: `taskText exceeds ${MAX_TASK_TEXT_LENGTH} characters` }, 413);
  }

  // 4.4: in-isolate rate limit — max ~20 requests/minute per origin/IP.
  const rateBlocked = guardRateLimit(request);
  if (rateBlocked) return rateBlocked;

  const baseUrl = (env.LLM_BASE_URL ?? '').replace(/\/+$/, '');
  const unconfigured = guardConfigured(env, baseUrl);
  if (unconfigured) return unconfigured;

  // Classify mode: intent classification before breakdown. Non-streaming,
  // small token cap; the client falls back to single-task on any failure.
  if (body.mode === 'classify') {
    return handleClassify(request, body, env, baseUrl);
  }

  // The system prompt is built server-side from the client's data-only
  // fields. The client never controls the instruction text.
  const messages = [
    { role: 'system', content: buildSystemPrompt(body) },
    { role: 'user', content: body.taskText },
  ];

  // request.signal is forwarded so an abandoned client request cancels the
  // upstream stream instead of burning tokens to completion.
  let upstream: Response;
  try {
    upstream = await fetch(`${baseUrl}/chat/completions`, {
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
        messages,
      }),
      signal: request.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      // Client went away — nothing to clean up (stateless by design).
      return json({ error: 'client cancelled' }, 499);
    }
    return json({ error: 'upstream fetch failed' }, 502);
  }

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
}

/** Classify mode: single task / multiple tasks / task + project assignment.
 *  Server-built prompt; the known project names ride along as data. */
async function handleClassify(
  request: Request,
  body: BreakdownRequest,
  env: ProxyEnv,
  baseUrl: string,
): Promise<Response> {
  // Project names are data only (clamped: 20 names, 60 chars each).
  const projectNames = (body.projectNames ?? [])
    .filter((n) => typeof n === 'string')
    .slice(0, 20)
    .map((n) => n.slice(0, 60));

  const system = [
    'You classify a short message from a task app user into exactly one JSON object.',
    'Classes:',
    '- {"intent":"single","task":"<the task>","project":null} — one task, no project.',
    '- {"intent":"multi","tasks":["<task 1>","<task 2>"],"project":null} — the message contains 2+ separate tasks that should be offered separately.',
    '- {"intent":"single","task":"<the task>","project":"<name>"} — one task with a project assignment (e.g. "add to Biology: write abstract").',
    `Known projects: ${projectNames.length > 0 ? projectNames.join(', ') : '(none yet)'}.`,
    'Rules: split "write abstract and do laundry" into two tasks. Match project names case-insensitively to the known list; use the canonical spelling. Never invent a project not in the list. Keep tasks verbatim (trimmed). Return ONLY the JSON object, no prose.',
  ].join('\n');

  let upstream: Response;
  try {
    upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.LLM_API_KEY}`,
      },
      body: JSON.stringify({
        model: env.LLM_MODEL ?? 'gpt-4o-mini',
        stream: false,
        temperature: 0,
        max_tokens: 200,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: body.taskText },
        ],
      }),
      signal: request.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return json({ error: 'client cancelled' }, 499);
    }
    return json({ error: 'upstream fetch failed' }, 502);
  }
  if (!upstream.ok) {
    return json({ error: `upstream ${upstream.status}` }, 502);
  }

  // Best-effort parse: the client treats any malformed output as a
  // single-task fallback, so we pass the text through for it to validate.
  try {
    const data = (await upstream.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content ?? '';
    return json({ raw: text }, 200);
  } catch {
    return json({ error: 'unparseable upstream response' }, 502);
  }
}

/**
 * Server-side prompt construction. The client sends only task text and the
 * four behavioral metrics — never the instruction text. The energy
 * check-in is retired; the profile's own low-energy-blocker line carries
 * the adaptation signal. All client-supplied numbers are clamped.
 */
function buildSystemPrompt(body: BreakdownRequest): string {
  const clamp = (v: unknown, min: number, max: number): number | null => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    return Math.min(Math.max(v, min), max);
  };
  const profile = body.profile ?? {};
  const profileLines: string[] = [];
  const multiplier = clamp(profile.timeEstimationMultiplier, 0.5, 4);
  if (multiplier !== null && multiplier > 1) {
    // Context ONLY — the client pads the timer in startStep/StepsScreen.
    // The model must NOT also inflate its estimates, or the multiplier is
    // applied twice (the double-padding bug).
    profileLines.push(
      `- The user typically takes ${multiplier}x longer than they estimate. Give honest, un-padded estimates; the app adjusts the timer itself.`,
    );
  }
  const stallThreshold = clamp(profile.stallThreshold, 1, 6);
  if (stallThreshold !== null && stallThreshold < 5) {
    profileLines.push(
      `- Stalls historically rise after step ${stallThreshold}. Keep the breakdown at or under ${stallThreshold} steps.`,
    );
  }
  const blocker =
    typeof profile.topLowEnergyBlocker === 'string' &&
    ['too_big', 'distracted', 'unclear'].includes(profile.topLowEnergyBlocker)
      ? profile.topLowEnergyBlocker
      : null;
  if (blocker) {
    const blockerGuidance: Record<string, string> = {
      too_big: 'On low-energy days this user tends to stall because steps feel too big. Make step 1 a 2-minute physical micro-action (e.g. "open the doc and type a rough title").',
      distracted: 'On low-energy days this user gets distracted. Step 1 should be one single physical action with nothing else attached (e.g. "put phone in another room").',
      unclear: 'On low-energy days this user stalls because the next action is unclear. Step 1 must name the exact file/tool and the exact first action.',
    };
    const g = blockerGuidance[blocker];
    if (g) profileLines.push(g);
  }
  const bestTimeOfDay = clamp(profile.bestTimeOfDay, 0, 23);
  if (bestTimeOfDay !== null) {
    profileLines.push(`- The user's best completion window is around hour ${bestTimeOfDay}.`);
  }

  // maxSteps (used in the step-count rule below) reconciles the count cap
  // with the stall threshold so the two lines never contradict.
  const maxSteps = stallThreshold !== null ? Math.min(stallThreshold, 6) : 6;

  return [
    'You break a single task down into tiny, concrete, immediately-startable steps for a person with ADHD.',
    'Rules:',
    '- First step must be a physical micro-action that takes 2 minutes or less. Never generic ("research and outline"); always concrete ("open the doc and type a terrible title").',
    '- Each step states one action, names the exact tool/file/place, and includes an estimated duration in minutes.',
    // Reconciled with the stall-threshold profile line below: one cap, no
    // contradiction between "3-6" and "at most N".
    `- At most ${maxSteps} steps, 2-6 total. Short sentences.`,
    '- Keep steps small and concrete.',
    ...(profileLines.length > 0
      ? ["Behavioral profile (learned from this user's own sessions):", ...profileLines]
      : []),
    'Return ONLY a JSON array: [{"text": string, "estimatedMinutes": number}]. No prose, no markdown fences.',
  ].join('\n');
}

/** JSON response helper shared by both endpoints. */
export function json(data: unknown, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

// ---------------------------------------------------------------------------
// In-isolate rate limiter
// ---------------------------------------------------------------------------

const RATE_LIMIT_MAX = 20; // requests per window per client
const RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute
/** client key -> timestamps of requests inside the current window. */
const rateHits = new Map<string, number[]>();

/** Best-effort per-isolate limit; back with a host-side rate-limit rule in production. */
function isRateLimited(clientKey: string): boolean {
  const now = Date.now();
  const hits = (rateHits.get(clientKey) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (hits.length >= RATE_LIMIT_MAX) {
    rateHits.set(clientKey, hits);
    return true;
  }
  hits.push(now);
  rateHits.set(clientKey, hits);
  // Prune stale entries so the map cannot grow without bound.
  if (rateHits.size > 1000) {
    for (const [key, ts] of rateHits) {
      if (ts.every((t) => now - t >= RATE_LIMIT_WINDOW_MS)) rateHits.delete(key);
    }
  }
  return false;
}
