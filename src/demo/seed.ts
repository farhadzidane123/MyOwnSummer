/**
 * Anchor — Demo Mode: simulated 14-day history.
 * Generates session rows that produce a visibly "adapted" profile:
 * overruns estimates in the evening, stalls on later steps, low-energy
 * sessions blocked by "too_big". Clearly labelled as simulated in the UI.
 */

import type { SessionRow } from '../db/schema';

/**
 * Deterministic-ish generator so the demo is repeatable run-to-run.
 * 14 days ending "today", 1-3 sessions per day, mostly evening sessions.
 */
export function generateDemoHistory(now = Date.now()): SessionRow[] {
  const rows: SessionRow[] = [];
  const tasks = [
    'Write essay introduction',
    'Email supervisor about deadline',
    'Read chapter 4 and take notes',
    'Clean desk before studying',
    'Fill in the loan form',
  ];
  const DEFAULT_STEPS = [
    'Open the doc and type a rough title',
    'Write three messy bullet points',
    'Turn one bullet into a bad paragraph',
    'Read once and fix the worst sentence',
  ];

  const today = new Date(now);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 13);

  for (let day = 0; day < 14; day++) {
    const sessionsToday = day === 13 ? 2 : 1 + (day % 3 === 0 ? 1 : 0);
    for (let s = 0; s < sessionsToday; s++) {
      // Most sessions in the evening (hour 20); a few midday (hour 13).
      const hour = day % 4 === 1 ? 13 : 20;
      const startedAt =
        new Date(start.getFullYear(), start.getMonth(), start.getDate() + day, hour, 5 * s).getTime();

      const energy = (day + s) % 3 === 0 ? 'low' : (day + s) % 3 === 1 ? 'medium' : 'high';
      const task = tasks[(day + s) % tasks.length] ?? tasks[0]!;
      const stepList = DEFAULT_STEPS;
      const stepIndex = Math.min((day % 3) + s, stepList.length - 1);
      const estimated = 10;
      // Evening sessions systematically overrun (1.3-1.7x): the multiplier.
      const actual =
        hour === 20 ? estimated * (1.3 + ((day % 5) * 0.1)) : estimated * (0.9 + (day % 3) * 0.1);
      // Stalls concentrate on later steps (index >= 2): the stall threshold.
      const stalled = stepIndex >= 2 && day % 2 === 0;
      const stallSeconds = stalled ? 180 + (day % 4) * 60 : 0;
      const stallReasons = stalled ? (['too_big', 'distracted', 'unclear'] as const)[day % 3] === 'too_big'
        ? ['too_big' as const]
        : ['distracted' as const] : [];

      const completed = day % 5 !== 0 && !(energy === 'low' && day % 2 === 1);

      rows.push({
        startedAt,
        hourOfDay: hour,
        energy,
        taskText: task,
        stepIndex,
        stepText: stepList[stepIndex] ?? stepList[0]!,
        estimatedMinutes: estimated,
        actualMinutes: Math.round(actual),
        outcome: completed ? 'done' : day % 3 === 1 ? 'partly_done' : 'skipped',
        obstacle: energy === 'low' ? 'too_big' : stalled ? 'distracted' : undefined,
        stallSeconds,
        stallReasons,
        stepCount: stepList.length,
        wasRescued: stalled,
        simulated: true, // Demo Mode seed row — deletable, never real history
      });
    }
  }
  return rows;
}
