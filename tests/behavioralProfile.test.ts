import { describe, expect, it } from 'vitest';
import {
  computeBehavioralProfile,
  computeBestTimeOfDay,
  computeStallThreshold,
  computeTimeEstimationMultiplier,
  computeTopLowEnergyBlocker,
} from '../src/profile/behavioralProfile';
import { generateDemoHistory } from '../src/demo/seed';
import type { Obstacle, SessionRow } from '../src/db/schema';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

function row(overrides: Partial<SessionRow> = {}): SessionRow {
  const startedAt = new Date(2026, 11, 1, 10, 0, 0).getTime();
  return {
    startedAt,
    // Denormalized column must agree with startedAt unless overridden.
    hourOfDay: new Date(startedAt).getHours(),
    energy: 'medium',
    taskText: 'Write essay introduction',
    stepIndex: 0,
    stepText: 'Open doc and type a rough title',
    estimatedMinutes: 5,
    actualMinutes: 5,
    outcome: 'done',
    stallSeconds: 0,
    stallReasons: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// timeEstimationMultiplier
// ---------------------------------------------------------------------------

describe('computeTimeEstimationMultiplier', () => {
  it('returns default 1x on cold start (fewer than 3 sessions with estimates)', () => {
    const rows = [
      row({ estimatedMinutes: 5, actualMinutes: 12 }),
      row({ estimatedMinutes: 5, actualMinutes: 8 }),
    ];
    expect(computeTimeEstimationMultiplier(rows)).toBe(1);
  });

  it('computes the ratio of actual to estimated minutes (e.g. 1.45x)', () => {
    // ratios: 2, 1.5, 1.4 -> mean ~1.63
    const rows = [
      row({ estimatedMinutes: 10, actualMinutes: 20 }),
      row({ estimatedMinutes: 10, actualMinutes: 15 }),
      row({ estimatedMinutes: 10, actualMinutes: 14 }),
    ];
    expect(computeTimeEstimationMultiplier(rows)).toBe(1.63);
  });

  it('clamps extreme outliers to [0.5, 4]', () => {
    const rows = [
      row({ estimatedMinutes: 5, actualMinutes: 500 }),
      row({ estimatedMinutes: 5, actualMinutes: 480 }),
      row({ estimatedMinutes: 5, actualMinutes: 470 }),
    ];
    expect(computeTimeEstimationMultiplier(rows)).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// stallThreshold
// ---------------------------------------------------------------------------

describe('computeStallThreshold', () => {
  it('returns default 3 with too little data', () => {
    expect(computeStallThreshold([row(), row()])).toBe(3);
  });

  it('detects the step index where stalls rise', () => {
    // Steps 0-1 never stall; steps 2 AND 3 both stall ~80% of the time, so
    // the strongest rising edge is the k=2 boundary.
    const rows: SessionRow[] = [];
    for (let i = 0; i < 6; i++) {
      rows.push(row({ stepIndex: 0, outcome: 'done' }));
      rows.push(row({ stepIndex: 1, outcome: 'done' }));
    }
    for (let i = 0; i < 8; i++) {
      rows.push(row({ stepIndex: 2, stallSeconds: 240, stallReasons: ['too_big'] }));
      rows.push(row({ stepIndex: 3, stallSeconds: 300, stallReasons: ['distracted'] }));
    }
    for (let i = 0; i < 2; i++) {
      rows.push(row({ stepIndex: 2, stallSeconds: 0, stallReasons: [], outcome: 'partly_done' }));
      rows.push(row({ stepIndex: 3, stallSeconds: 0, stallReasons: [], outcome: 'partly_done' }));
    }
    // Exact rising edge: stalls begin at step index 2, so threshold = 2.
    // (An inverted comparison would return a higher k and fail this.)
    expect(computeStallThreshold(rows)).toBe(2);
  });

  it('does not confuse a FALLING stall rate with a rising edge', () => {
    // Stalls concentrated early (steps 0-1); later steps are clean, and the
    // overall stall rate is low. No rising edge exists, so the default 3
    // applies — the split at the falling boundary must NOT be picked.
    const rows: SessionRow[] = [];
    for (let i = 0; i < 2; i++) {
      rows.push(row({ stepIndex: 0, stallSeconds: 240, stallReasons: ['too_big'] }));
      rows.push(row({ stepIndex: 1, stallSeconds: 300, stallReasons: ['distracted'] }));
    }
    for (let i = 0; i < 6; i++) {
      rows.push(row({ stepIndex: 2, outcome: 'done' }));
      rows.push(row({ stepIndex: 3, outcome: 'done' }));
    }
    expect(computeStallThreshold(rows)).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// topLowEnergyBlocker
// ---------------------------------------------------------------------------

describe('computeTopLowEnergyBlocker', () => {
  it('returns null with no low-energy sessions', () => {
    expect(computeTopLowEnergyBlocker([row({ energy: 'high' })])).toBeNull();
  });

  it('finds the most frequent blocker on low-energy sessions', () => {
    const blocker: Obstacle = 'too_big';
    const rows = [
      row({ energy: 'low', obstacle: blocker }),
      row({ energy: 'low', obstacle: blocker }),
      row({ energy: 'low', obstacle: 'distracted' }),
    ];
    expect(computeTopLowEnergyBlocker(rows)).toBe('too_big');
  });

  it('ignores blockers from high-energy sessions', () => {
    const rows = [
      row({ energy: 'high', obstacle: 'distracted' }),
      row({ energy: 'high', obstacle: 'distracted' }),
      row({ energy: 'low', obstacle: 'too_big' }),
      row({ energy: 'low', obstacle: 'too_big' }),
    ];
    expect(computeTopLowEnergyBlocker(rows)).toBe('too_big');
  });
});

// ---------------------------------------------------------------------------
// bestTimeOfDay
// ---------------------------------------------------------------------------

describe('computeBestTimeOfDay', () => {
  it('returns null with no finished sessions', () => {
    expect(computeBestTimeOfDay([row({ outcome: undefined })])).toBeNull();
  });

  it('finds the hour with the best completion rate', () => {
    const rows: SessionRow[] = [];
    // 9am: 3/4 done; 2pm: 3/4 done; 8pm: 4/4 done.
    for (let i = 0; i < 3; i++) {
      rows.push(row({ startedAt: hourAt(9), hourOfDay: 9, outcome: 'done' }));
    }
    rows.push(row({ startedAt: hourAt(9), hourOfDay: 9, outcome: 'skipped' }));
    for (let i = 0; i < 3; i++) {
      rows.push(row({ startedAt: hourAt(14), hourOfDay: 14, outcome: 'done' }));
    }
    rows.push(row({ startedAt: hourAt(14), hourOfDay: 14, outcome: 'skipped' }));
    for (let i = 0; i < 4; i++) {
      rows.push(row({ startedAt: hourAt(20), hourOfDay: 20, outcome: 'done' }));
    }
    expect(computeBestTimeOfDay(rows)).toBe(20);
  });

  it('ignores hour buckets with fewer than 2 sessions', () => {
    const rows: SessionRow[] = [];
    // 5 finished sessions total (meets the confidence bar); the lone 7am
    // session is still ignored as a bucket with < 2 sessions.
    rows.push(row({ startedAt: hourAt(7), hourOfDay: 7, outcome: 'done' })); // lone 7am
    for (let i = 0; i < 4; i++) {
      rows.push(row({ startedAt: hourAt(10), hourOfDay: 10, outcome: 'done' }));
    }
    expect(computeBestTimeOfDay(rows)).toBe(10);
  });

  it('returns null below the confidence bar (fewer than 5 finished sessions)', () => {
    const rows = [
      row({ startedAt: hourAt(10), hourOfDay: 10, outcome: 'done' }),
      row({ startedAt: hourAt(10), hourOfDay: 10, outcome: 'done' }),
      row({ startedAt: hourAt(10), hourOfDay: 10, outcome: 'done' }),
      row({ startedAt: hourAt(10), hourOfDay: 10, outcome: 'done' }),
    ];
    // Only 4 finished sessions: no "peaks around X" claim is credible yet.
    expect(computeBestTimeOfDay(rows)).toBeNull();
  });
});

function hourAt(hour: number): number {
  // Local-time date so new Date(...).getHours() returns `hour` in any timezone.
  return new Date(2026, 11, 1, hour, 0, 0).getTime();
}

// ---------------------------------------------------------------------------
// Full profile + pill copy
// ---------------------------------------------------------------------------

describe('computeBehavioralProfile', () => {
  it('Day 1 (empty rows) yields the neutral profile with no adaptations', () => {
    const p = computeBehavioralProfile([]);
    expect(p.sessionCount).toBe(0);
    expect(p.timeEstimationMultiplier).toBe(1);
    expect(p.stallThreshold).toBe(3);
    expect(p.topLowEnergyBlocker).toBeNull();
    expect(p.bestTimeOfDay).toBeNull();
    expect(p.adaptations).toEqual([]);
    expect(p.inputsUsed.multiplier).toBe(false);
  });

  it('Day 14 simulated history yields adaptations and pill copy', () => {
    const rows: SessionRow[] = [];
    // 14 days of evening sessions, consistently overrunning estimates,
    // stalling on later steps, low-energy with "too_big".
    for (let day = 0; day < 14; day++) {
      const startedAt = new Date(2026, 11, 1 + day, 20, 0, 0).getTime();
      rows.push(
        row({
          startedAt,
          hourOfDay: 20,
          energy: day % 3 === 0 ? 'low' : 'medium',
          estimatedMinutes: 10,
          actualMinutes: day % 4 === 0 ? 12 : 16,
          outcome: day % 5 === 0 ? 'partly_done' : 'done',
          obstacle: day % 3 === 0 ? 'too_big' : undefined,
          stepIndex: 2,
          stallSeconds: day % 2 === 0 ? 260 : 0,
          stallReasons: day % 2 === 0 ? ['too_big'] : [],
        }),
      );
    }
    const p = computeBehavioralProfile(rows);
    expect(p.sessionCount).toBe(14);
    expect(p.timeEstimationMultiplier).toBeGreaterThan(1);
    expect(p.topLowEnergyBlocker).toBe('too_big');
    expect(p.bestTimeOfDay).toBe(20);
    expect(p.adaptations.length).toBeGreaterThan(0);
    // Pill copy style: verb-first, screen-visible, no raw enum leaked.
    expect(p.adaptations.some((a) => a.includes('Watch the timer'))).toBe(true);
    expect(p.adaptations.some((a) => a.includes('too big'))).toBe(true);
    expect(p.adaptations.some((a) => a.includes('too_big'))).toBe(false);
    expect(p.adaptations.some((a) => a.toLowerCase().includes('evening'))).toBe(true);
  });

  it('live actions visibly move the numbers (completing a step changes the profile)', () => {
    const base = [
      row({ estimatedMinutes: 10, actualMinutes: 20 }),
      row({ estimatedMinutes: 10, actualMinutes: 15 }),
    ];
    const before = computeBehavioralProfile(base);
    const after = computeBehavioralProfile([
      ...base,
      row({ estimatedMinutes: 10, actualMinutes: 14 }),
    ]);
    expect(after.timeEstimationMultiplier).not.toBe(before.timeEstimationMultiplier);
  });
});

// ---------------------------------------------------------------------------
// Demo Mode seed (2.4): the seeded history must produce a visibly adapted
// profile so the Day 1 vs Day 14 demo contrast lands.
// ---------------------------------------------------------------------------

describe('generateDemoHistory + profile', () => {
  it('seeds 14 days that yield a strongly adapted profile', () => {
    const rows = generateDemoHistory(new Date(2026, 11, 1, 12, 0, 0).getTime());
    expect(rows.length).toBeGreaterThanOrEqual(14);

    const p = computeBehavioralProfile(rows);
    // Evening overruns baked into the seed: multiplier well above 1.2.
    expect(p.timeEstimationMultiplier).toBeGreaterThan(1.2);
    // Low-energy sessions blocked by "too big" most of the time.
    expect(p.topLowEnergyBlocker).toBe('too_big');
    // Multiple visible adaptations for the pill.
    expect(p.adaptations.length).toBeGreaterThanOrEqual(3);
    // Evening-dominant history: best time should be hour 13 or 20.
    expect([13, 20]).toContain(p.bestTimeOfDay);
  });

  it('covers all 14 days ending today, mostly evening sessions', () => {
    const now = new Date(2026, 11, 15, 9, 0, 0).getTime();
    const rows = generateDemoHistory(now);
    const days = new Set(rows.map((r) => new Date(r.startedAt).toDateString()));
    expect(days.size).toBe(14);
    const hours = new Set(rows.map((r) => r.hourOfDay));
    expect(hours.has(20)).toBe(true);
  });
});
