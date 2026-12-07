/**
 * Anchor — Behavioral Profile: simple statistics over stored session rows.
 * No ML. Computed live on-device from IndexedDB rows on every change.
 *
 * The profile drives:
 *  - breakdown prompts (first-step style, step count ceiling, step sizing)
 *  - timer padding (timeEstimationMultiplier)
 *  - the "Adapted for you" pill (adaptation reasons)
 */

import type { EnergyLevel, Obstacle, SessionRow } from '../db/schema';

// ---------------------------------------------------------------------------
// Profile shape
// ---------------------------------------------------------------------------

/** Default multiplier used before the user has any completed sessions. */
export const DEFAULT_TIME_MULTIPLIER = 1;

/**
 * Below this many sessions with estimates+actuals, the multiplier stays at
 * the default so one bad data point cannot dominate (Day 1 cold start).
 */
export const MIN_SESSIONS_FOR_MULTIPLIER = 3;

export interface BehavioralProfile {
  /** actual minutes / estimated minutes, e.g. 1.45. NaN-safe: >= 0.5. */
  timeEstimationMultiplier: number;
  /** Step index at which stalls start rising; max steps shown at once. */
  stallThreshold: number;
  /** Most frequent obstacle/reason on low-energy sessions. */
  topLowEnergyBlocker: Obstacle | null;
  /** Hour bucket (0-23) with the best completion rate (>= 2 sessions). */
  bestTimeOfDay: number | null;
  /** Completion rate by hour bucket, for the insights view. */
  completionByHour: Array<{ hour: number; sessions: number; completionRate: number }>;
  /** Number of sessions the profile was computed from. */
  sessionCount: number;
  /** Human-readable explanations for the "Adapted for you" pill. */
  adaptations: string[];
  /** Which inputs actually drove an adaptation (used for the pill copy). */
  inputsUsed: {
    multiplier: boolean;
    stallThreshold: boolean;
    lowEnergyBlocker: boolean;
    bestTimeOfDay: boolean;
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const LOW_ENERGY: EnergyLevel = 'low';

function mean(xs: number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

function roundTo(x: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(x * f) / f;
}

function hourOf(startedAt: number): number {
  return new Date(startedAt).getHours();
}

/** A row counts toward completion stats only once it has an outcome. */
function isCompleted(row: SessionRow): boolean {
  return row.outcome === 'done';
}

/** Collect every stall reason + obstacle a row recorded, as blocker tags. */
function rowBlockers(row: SessionRow): Obstacle[] {
  const out: Obstacle[] = [];
  if (row.obstacle) out.push(row.obstacle);
  if (row.stallReasons) out.push(...row.stallReasons);
  return out;
}

function mostFrequent<T extends string>(items: T[]): T | null {
  if (items.length === 0) return null;
  const counts = new Map<T, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  let best: T | null = null;
  let bestCount = 0;
  for (const [item, count] of counts) {
    if (count > bestCount) {
      best = item;
      bestCount = count;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Metric: time estimation multiplier
// ---------------------------------------------------------------------------

/**
 * Ratio of actual to estimated minutes over completed-or-attempted sessions.
 * Weighted per-session mean; clamped to [0.5, 4] so one wild row can't wreck
 * the timer, and floored at 0.5 to avoid zero/negative padding.
 */
export function computeTimeEstimationMultiplier(rows: SessionRow[]): number {
  const ratios = rows
    .filter(
      (r) =>
        r.estimatedMinutes !== undefined &&
        r.estimatedMinutes > 0 &&
        r.actualMinutes !== undefined &&
        r.actualMinutes >= 0,
    )
    .map((r) => (r.actualMinutes as number) / (r.estimatedMinutes as number));
  if (ratios.length < MIN_SESSIONS_FOR_MULTIPLIER) return DEFAULT_TIME_MULTIPLIER;
  const m = mean(ratios);
  return roundTo(Math.min(Math.max(m, 0.5), 4), 2);
}

// ---------------------------------------------------------------------------
// Metric: stall threshold
// ---------------------------------------------------------------------------

/**
 * Step index where stalls begin rising. We split rows at each candidate step
 * index k and find the k whose right side has a clearly HIGHER stall rate
 * than its left side (max rise). Fallback heuristics: overall stall rate.
 *
 * Used as the *maximum steps shown at once* so the UI never front-loads more
 * steps than the user historically survives before stalling.
 */
export function computeStallThreshold(rows: SessionRow[]): number {
  const DEFAULT_THRESHOLD = 3;

  const stalled = rows.filter(
    (r) => (r.stallSeconds ?? 0) > 0 || (r.stallReasons?.length ?? 0) > 0,
  );
  // Not enough evidence yet: keep a safe small default.
  if (rows.length < 3 || stalled.length < 1) return DEFAULT_THRESHOLD;

  const stallRate = (rs: SessionRow[]): number =>
    rs.length === 0 ? 0 : rs.filter((r) => (r.stallSeconds ?? 0) > 0 || (r.stallReasons?.length ?? 0) > 0).length / rs.length;

  let bestK = DEFAULT_THRESHOLD;
  let bestRise = 0;
  for (let k = 1; k <= 6; k++) {
    const left = rows.filter((r) => r.stepIndex < k);
    const right = rows.filter((r) => r.stepIndex >= k);
    if (left.length < 2 || right.length < 2) continue;
    // Rising edge: stall rate(right) - stall rate(left) must be positive.
    const rise = stallRate(right) - stallRate(left);
    if (rise > bestRise) {
      bestRise = rise;
      bestK = k;
    }
  }
  if (bestRise === 0) {
    // No clear rising edge: if overall stall rate is high, be conservative.
    return stallRate(rows) > 0.4 ? 2 : DEFAULT_THRESHOLD;
  }
  return Math.min(Math.max(bestK, 1), 6);
}

// ---------------------------------------------------------------------------
// Metric: top blocker on low-energy sessions
// ---------------------------------------------------------------------------

/**
 * Most frequent obstacle/stall reason across sessions that started at low
 * energy. Drives the style of the generated first step (e.g. 'too_big' ->
 * ultra-tiny opening action).
 */
export function computeTopLowEnergyBlocker(
  rows: SessionRow[],
): Obstacle | null {
  const low = rows.filter((r) => r.energy === LOW_ENERGY);
  if (low.length === 0) return null;
  const blockers = low.flatMap(rowBlockers);
  if (blockers.length === 0) return null;
  const top = mostFrequent<Obstacle>(blockers);
  // Require a simple majority-ish signal so the pill doesn't over-claim.
  const topCount = blockers.filter((b) => b === top).length;
  return topCount >= 2 ? top : null;
}

// ---------------------------------------------------------------------------
// Metric: best time of day
// ---------------------------------------------------------------------------

/**
 * Hour of day for a row: uses the denormalized `hourOfDay` column when valid,
 * else recomputes from `startedAt` (legacy rows).
 */
function hourOfRow(r: SessionRow): number {
  if (typeof r.hourOfDay === 'number' && r.hourOfDay >= 0 && r.hourOfDay <= 23) {
    return r.hourOfDay;
  }
  return hourOf(r.startedAt);
}

/**
 * Hour bucket with the highest completion rate. Confidence bar: at least
 * 5 finished sessions overall and 2 in the winning bucket — "peaks around
 * 4pm" off two sessions undermines the adaptation's credibility, so weak
 * data returns null (no claim shown). The seeded 14-day history passes.
 */
export const MIN_SESSIONS_FOR_BEST_TIME = 5;

export function computeBestTimeOfDay(rows: SessionRow[]): number | null {
  const finished = rows.filter((r) => r.outcome !== undefined);
  if (finished.length < MIN_SESSIONS_FOR_BEST_TIME) return null;

  const buckets = new Map<number, { done: number; total: number }>();
  for (const r of finished) {
    const hour = hourOfRow(r);
    const b = buckets.get(hour) ?? { done: 0, total: 0 };
    b.total += 1;
    if (isCompleted(r)) b.done += 1;
    buckets.set(hour, b);
  }

  let bestHour: number | null = null;
  let bestRate = -1;
  for (const [hour, b] of buckets) {
    if (b.total < 2) continue;
    const rate = b.done / b.total;
    if (rate > bestRate) {
      bestRate = rate;
      bestHour = hour;
    }
  }
  return bestHour;
}

function computeCompletionByHour(rows: SessionRow[]): BehavioralProfile['completionByHour'] {
  const finished = rows.filter((r) => r.outcome !== undefined);
  const buckets = new Map<number, { done: number; total: number }>();
  for (const r of finished) {
    const hour = hourOfRow(r);
    const b = buckets.get(hour) ?? { done: 0, total: 0 };
    b.total += 1;
    if (isCompleted(r)) b.done += 1;
    buckets.set(hour, b);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([hour, b]) => ({
      hour,
      sessions: b.total,
      completionRate: roundTo(b.done / b.total, 2),
    }));
}

// ---------------------------------------------------------------------------
// Top-level: compute the profile + pill copy
// ---------------------------------------------------------------------------

const DEFAULT_STALL_THRESHOLD = 3;

/**
 * Compute the full Behavioral Profile from all stored session rows.
 * Pure function: same rows in, same profile out. Called after every session
 * write and whenever Demo Mode toggles, so live actions visibly move the
 * numbers.
 */
export function computeBehavioralProfile(rows: SessionRow[]): BehavioralProfile {
  const timeEstimationMultiplier = computeTimeEstimationMultiplier(rows);
  const stallThreshold = computeStallThreshold(rows);
  const topLowEnergyBlocker = computeTopLowEnergyBlocker(rows);
  const bestTimeOfDay = computeBestTimeOfDay(rows);
  const completionByHour = computeCompletionByHour(rows);

  const adaptations: string[] = [];

  const multiplierUsed = timeEstimationMultiplier !== DEFAULT_TIME_MULTIPLIER;
  if (multiplierUsed) {
    const pct = Math.round((timeEstimationMultiplier - 1) * 100);
    // Pill voice: physical verb first, say what the user will SEE on
    // screen, then a short hook (max ~8 words) about why it helps.
    adaptations.push(
      pct > 0
        ? `Watch the timer ring: it now runs ${pct}% longer. Extra air means it closes before panic does.`
        : `Watch the timer hit zero before you expect it: ${Math.abs(pct)}% tighter. Finishing early is the streak.`,
    );
  }

  const stallUsed = stallThreshold !== DEFAULT_STALL_THRESHOLD;
  if (stallUsed) {
    if (stallThreshold < DEFAULT_STALL_THRESHOLD) {
      adaptations.push(
        `Count the steps on screen: only ${stallThreshold} at once. Fewer listed means the next one is obvious.`,
      );
    } else {
      adaptations.push(
        `Count the steps on screen: up to ${stallThreshold} at once. You keep momentum deeper now.`,
      );
    }
  }

  const blockerUsed = topLowEnergyBlocker !== null;
  if (blockerUsed) {
    // Human-readable phrasing — no raw enum values in user-facing copy.
    const blockerLabel: Record<string, string> = {
      too_big: 'steps feeling too big',
      distracted: 'getting distracted',
      unclear: 'the next action being unclear',
      tired: 'tiredness',
      interrupted: 'interruptions',
      no_time: 'running out of time',
      other: 'something else',
    };
    adaptations.push(
      `Glance at your first step on tired days: it starts extra small, because ${blockerLabel[topLowEnergyBlocker] ?? topLowEnergyBlocker} is what usually stops you. One tiny step still counts.`,
    );
  }

  const bestTimeUsed = bestTimeOfDay !== null;
  if (bestTimeUsed) {
    const label =
      bestTimeOfDay < 12
        ? 'morning'
        : bestTimeOfDay < 17
          ? 'afternoon'
          : 'evening';
    adaptations.push(
      `Start a task around ${formatHour(bestTimeOfDay)}: that is when your rings close most often. ${label} is your window.`,
    );
  }

  return {
    timeEstimationMultiplier,
    stallThreshold,
    topLowEnergyBlocker,
    bestTimeOfDay,
    completionByHour,
    sessionCount: rows.length,
    adaptations,
    inputsUsed: {
      multiplier: multiplierUsed,
      stallThreshold: stallUsed,
      lowEnergyBlocker: blockerUsed,
      bestTimeOfDay: bestTimeUsed,
    },
  };
}

function formatHour(hour: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  const suffix = hour < 12 ? 'am' : 'pm';
  return `${h}${suffix}`;
}
