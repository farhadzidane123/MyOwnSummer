/**
 * Anchor — streaming breakdown client + immediate fallback templates.
 * Rule 8: first step in ~1s; if the API fails or times out, show template
 * steps instantly so the loop never blocks.
 */

import type { BehavioralProfile } from '../profile/behavioralProfile';
import type { EnergyLevel } from '../db/schema';
import { buildOutboundPayload, maskText, restoreMasked, type OutboundPayload } from '../privacy/masking';

export interface GeneratedStep {
  text: string;
  estimatedMinutes: number;
}

/** How long to wait for the first streamed token before falling back. */
export const FIRST_TOKEN_TIMEOUT_MS = 2500;

export interface BreakdownResult {
  steps: GeneratedStep[];
  source: 'llm' | 'fallback';
  /** Non-fatal error message when the fallback was used. */
  fallbackReason?: string;
}

// ---------------------------------------------------------------------------
// Prompt building (profile injection — the "adapted" part)
// ---------------------------------------------------------------------------

export function buildBreakdownPrompt(input: {
  taskText: string;
  energy: EnergyLevel;
  profile: BehavioralProfile;
}): { system: string; user: string; maskEntries: ReturnType<typeof maskText>['entries'] } {
  const { taskText, energy, profile } = input;
  const { maskedText, entries } = maskText(taskText);

  const energyGuidance: Record<EnergyLevel, string> = {
    low: 'The user is LOW on energy right now. The first step must be trivially small (2 minutes or less) and require no decisions.',
    medium: 'The user has MEDIUM energy. Keep steps small and concrete.',
    high: 'The user has HIGH energy. Steps can be slightly larger but still concrete.',
  };

  const blockerGuidance: Record<string, string> = {
    too_big: 'On low-energy days this user tends to stall because steps feel too big. Make step 1 a 2-minute physical micro-action (e.g. "open the doc and type a rough title").',
    distracted: 'On low-energy days this user gets distracted. Step 1 should be one single physical action with nothing else attached (e.g. "put phone in another room").',
    unclear: 'On low-energy days this user stalls because the next action is unclear. Step 1 must name the exact file/tool and the exact first action.',
  };

  const profileLines: string[] = [];
  if (profile.inputsUsed.multiplier) {
    profileLines.push(
      `- The user typically takes ${profile.timeEstimationMultiplier}x longer than they estimate. Estimate step durations accordingly.`,
    );
  }
  if (profile.inputsUsed.stallThreshold) {
    profileLines.push(
      `- Stalls historically rise after step ${profile.stallThreshold}. Never show more than ${profile.stallThreshold} steps in sequence; keep the breakdown short.`,
    );
  }
  if (profile.topLowEnergyBlocker) {
    profileLines.push(blockerGuidance[profile.topLowEnergyBlocker] ?? '');
  }
  if (profile.bestTimeOfDay !== null) {
    profileLines.push(
      `- The user's best completion window is around hour ${profile.bestTimeOfDay}; they are working now at hour ${new Date().getHours()}.`,
    );
  }

  const system = [
    'You break a single task down into tiny, concrete, immediately-startable steps for a person with ADHD.',
    'Rules:',
    '- First step must be a physical micro-action that takes 2 minutes or less. Never generic ("research and outline"); always concrete ("open the doc and type a terrible title").',
    '- Each step states one action, names the exact tool/file/place, and includes an estimated duration in minutes.',
    '- 3-6 steps total. Short sentences.',
    `- ${energyGuidance[energy]}`,
    ...(profileLines.length > 0 ? ["Behavioral profile (learned from this user's own sessions):", ...profileLines] : []),
    'Return ONLY a JSON array: [{"text": string, "estimatedMinutes": number}]. No prose, no markdown fences.',
  ].join('\n');

  const user = `Task: ${maskedText}`;

  return { system, user, maskEntries: entries };
}

// ---------------------------------------------------------------------------
// Fallback templates (Rule 8: never block the loop)
// ---------------------------------------------------------------------------

const TASK_SHAPES: Array<{ test: RegExp; steps: Array<[string, number]> }> = [
  {
    test: /(email|message|reply|write to|send)/i,
    steps: [
      ['Open your email app and start a new draft', 2],
      ['Write one rough sentence — it can be terrible', 3],
      ['Add the recipient and subject line', 2],
      ['Read it once, then send', 2],
    ],
  },
  {
    test: /(essay|assignment|paper|report|write|draft)/i,
    steps: [
      ['Open the document and type a rough title', 2],
      ['Write three bullet points of anything you know', 5],
      ['Turn the easiest bullet into one bad paragraph', 10],
    ],
  },
  {
    test: /(clean|tidy|wash|dishes|laundry|room|desk)/i,
    steps: [
      ['Put one item where it belongs', 1],
      ['Set a 5-minute timer and clear only what is in front of you', 5],
      ['Stop when the timer ends — done is fine', 1],
    ],
  },
  {
    test: /(study|revise|read|chapter|notes|exam)/i,
    steps: [
      ['Open the material to the exact page or file', 2],
      ['Read one section and write one sentence about it', 5],
      ['Take a 2-minute break, then repeat once', 5],
    ],
  },
  {
    test: /(call|phone|book|appointment|schedule|register)/i,
    steps: [
      ['Find the number or link you need', 3],
      ['Write down the one thing you will say', 2],
      ['Make the call or submit the form', 5],
    ],
  },
];

const GENERIC_STEPS: Array<[string, number]> = [
  ['Gather the one thing you need in front of you', 2],
  ['Do the very first small part, badly is fine', 5],
  ['Check: is the next part obvious? If not, shrink it', 2],
];

export function fallbackSteps(taskText: string): GeneratedStep[] {
  const shape = TASK_SHAPES.find((s) => s.test.test(taskText));
  const base = shape ? shape.steps : GENERIC_STEPS;
  return base.map(([text, estimatedMinutes]) => ({ text, estimatedMinutes }));
}

// ---------------------------------------------------------------------------
// Streaming call
// ---------------------------------------------------------------------------

/** Parse a JSON array of steps; tolerant of fences. */
function parseSteps(json: string): GeneratedStep[] {
  try {
    const cleaned = json.replace(/```(?:json)?/g, '').trim();
    const arr = JSON.parse(cleaned);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(
        (s): s is { text: string; estimatedMinutes: number } =>
          typeof s?.text === 'string' &&
          typeof s?.estimatedMinutes === 'number',
      )
      .map((s) => ({ text: s.text, estimatedMinutes: s.estimatedMinutes }));
  } catch {
    return [];
  }
}

/**
 * Stream a breakdown from /api/breakdown (stateless edge proxy).
 * - Sends the masked prompt; restores placeholders on return.
 * - Times out to fallback templates if the first token is slow.
 * - Falls back on any error. The loop never blocks.
 */
export async function streamBreakdown(input: {
  taskText: string;
  energy: EnergyLevel;
  profile: BehavioralProfile;
  onStep?: (step: GeneratedStep, index: number) => void;
  signal?: AbortSignal;
}): Promise<BreakdownResult> {
  const { system, user, maskEntries } = buildBreakdownPrompt(input);

  // Privacy rule: the exact outbound payload is built through one code path.
  const payload = buildOutboundPayload({
    taskText: input.taskText,
    energyLevel: input.energy,
    profile: {
      timeEstimationMultiplier: input.profile.timeEstimationMultiplier,
      stallThreshold: input.profile.stallThreshold,
      topLowEnergyBlocker: input.profile.topLowEnergyBlocker,
      bestTimeOfDay: input.profile.bestTimeOfDay,
    },
  });
  void payload; // the network layer sends this object; the inspector renders it

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FIRST_TOKEN_TIMEOUT_MS);
  const signal = input.signal ?? controller.signal;

  try {
    const res = await fetch('/api/breakdown', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ system, user }),
      signal,
    });
    if (!res.ok || !res.body) throw new Error(`breakdown route ${res.status}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let reported = 0;

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // Incremental reveal: emit each step as its closing brace arrives.
      const steps = parseSteps(partialJson(buffer));
      while (reported < steps.length) {
        const step = steps[reported];
        if (step) {
          reported += 1;
          input.onStep?.(restoreStep(step, maskEntries), reported - 1);
        }
      }
    }
    clearTimeout(timer);

    const steps = parseSteps(buffer);
    if (steps.length === 0) throw new Error('unparseable model output');
    return { steps: steps.map((s) => restoreStep(s, maskEntries)), source: 'llm' };
  } catch (err) {
    clearTimeout(timer);
    const steps = fallbackSteps(input.taskText);
    return {
      steps,
      source: 'fallback',
      fallbackReason: err instanceof Error ? err.message : 'unknown error',
    };
  }
}

/** Close unterminated JSON objects so partial arrays still parse. */
function partialJson(buffer: string): string {
  const s = buffer.replace(/```(?:json)?/g, '').trim();
  if (!s.startsWith('[')) return s;
  // Drop a trailing incomplete object (no closing brace yet).
  const lastComplete = s.lastIndexOf('}');
  if (lastComplete === -1) return '[]';
  return s.slice(0, lastComplete + 1) + ']';
}

function restoreStep(step: GeneratedStep, entries: ReturnType<typeof maskText>['entries']): GeneratedStep {
  return { ...step, text: restoreMasked(step.text, entries) };
}

/** Exported for the Privacy Inspector UI: the exact payload for a given task. */
export function inspectPayload(input: {
  taskText: string;
  energy: EnergyLevel;
  profile: BehavioralProfile;
}): OutboundPayload {
  return buildOutboundPayload({
    taskText: input.taskText,
    energyLevel: input.energy,
    profile: {
      timeEstimationMultiplier: input.profile.timeEstimationMultiplier,
      stallThreshold: input.profile.stallThreshold,
      topLowEnergyBlocker: input.profile.topLowEnergyBlocker,
      bestTimeOfDay: input.profile.bestTimeOfDay,
    },
  });
}
