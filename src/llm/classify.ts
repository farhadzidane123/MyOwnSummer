/**
 * Anchor — intent classification before breakdown.
 *
 * Sends the message to /api/breakdown (mode=classify) and parses the
 * result. Any failure — network, timeout, malformed model output —
 * returns null, and the caller treats the whole message as a single
 * task. A local heuristic also detects "Project: task" prefixes and
 * "a and b" splits without the network, used as the offline result.
 */

export interface ClassifiedMessage {
  intent: 'single' | 'multi';
  /** single: the one task; multi: the 2+ separate tasks. */
  tasks: string[];
  /** Canonical project name when an assignment was detected. */
  project: string | null;
}

/** ms before we give up and fall back to the local heuristic. */
const CLASSIFY_TIMEOUT_MS = 3500;

/** Classify via the LLM proxy; null means "caller, use the heuristic". */
export async function classifyMessage(
  taskText: string,
  projectNames: string[],
): Promise<ClassifiedMessage | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLASSIFY_TIMEOUT_MS);
  try {
    const res = await fetch('/api/breakdown', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskText, mode: 'classify', projectNames }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { raw?: string };
    return parseClassification(data.raw ?? '', projectNames);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Parse the model's JSON; strict validation, null on anything off. */
export function parseClassification(
  raw: string,
  projectNames: string[],
): ClassifiedMessage | null {
  const stripped = raw.trim().replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const obj = parsed as {
    intent?: unknown;
    task?: unknown;
    tasks?: unknown;
    project?: unknown;
  };
  // Validate against the known list; the model may not invent projects.
  const known = projectNames.find(
    (p) => typeof obj.project === 'string' && p.toLowerCase() === obj.project.toLowerCase(),
  );
  const project = known ?? null;
  if (obj.intent === 'single' && typeof obj.task === 'string' && obj.task.trim()) {
    return { intent: 'single', tasks: [obj.task.trim()], project };
  }
  if (
    obj.intent === 'multi' &&
    Array.isArray(obj.tasks) &&
    obj.tasks.length >= 2 &&
    obj.tasks.every((t) => typeof t === 'string' && t.trim())
  ) {
    return { intent: 'multi', tasks: obj.tasks.map((t) => t.trim()), project };
  }
  return null;
}

/**
 * Offline heuristic: no network, no LLM. Detects:
 * - "Project: task" / "add to Project: task" prefixes against known names
 * - "a and b" / "a, b" two-part splits (conservative: only one connector)
 * Always returns a usable result (worst case: the whole message, no split).
 */
export function heuristicClassify(
  taskText: string,
  projectNames: string[],
): ClassifiedMessage {
  let text = taskText.trim();
  let project: string | null = null;

  // Project prefix: "add to X: ..." / "X: ..." against known names.
  for (const name of projectNames) {
    const patterns = [
      new RegExp(`^add\\s+to\\s+${escapeRe(name)}\\s*:\\s*`, 'i'),
      new RegExp(`^${escapeRe(name)}\\s*:\\s*`, 'i'),
    ];
    for (const re of patterns) {
      const m = text.match(re);
      if (m) {
        project = name;
        text = text.slice(m[0].length).trim();
        break;
      }
    }
    if (project) break;
  }

  // Two-task split on a single connector — conservative by design: only
  // "a and b" or "a, and b"; longer chains stay one task (LLM handles those).
  if (!project) {
    const andMatch = text.match(/^(.{3,}?)\s+(?:,\s*and|and|&)\s+(.{3,})$/i);
    if (andMatch && andMatch[1] && andMatch[2]) {
      return {
        intent: 'multi',
        tasks: [andMatch[1].trim(), andMatch[2].trim()],
        project: null,
      };
    }
  }
  return { intent: 'single', tasks: [text], project };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
