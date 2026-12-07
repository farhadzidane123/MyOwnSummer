/** Core domain types persisted in IndexedDB. Shared by db, profile, ui, llm. */

/** 1-tap energy check-in options. Keep the list short; it's 1 tap. */
export type EnergyLevel = 'low' | 'medium' | 'high';

/** 1-tap outcome after a step's focus session. */
export type Outcome = 'done' | 'partly_done' | 'skipped';

/** 1-tap reason when the user taps "I'm Stuck". */
export type StallReason = 'too_big' | 'distracted' | 'unclear';

/** Optional obstacle tags captured at outcome time. */
export type Obstacle =
  | 'too_big'
  | 'distracted'
  | 'unclear'
  | 'tired'
  | 'interrupted'
  | 'no_time'
  | 'other';

/** A named group of tasks (v3). Projects organize entry points, never
 *  interrupt the one-task-at-a-time flow. v5: optional freeform notes. */
export interface ProjectRow {
  /** Auto-increment key from IndexedDB. */
  id?: number;
  name: string;
  /** Epoch ms when the project was created. */
  createdAt: number;
  /** Freeform notes (v5): line breaks, `#` headings, `-` bullets — plain
   *  text, minimal markdown. Optional: omitted on pre-v5 rows. */
  notes?: string;
}

/** A task belonging to a project (v3). Tapping one starts the step flow. */
export interface TaskRow {
  /** Auto-increment key from IndexedDB. */
  id?: number;
  /** Owning project's id. */
  projectsId: number;
  title: string;
  /** Epoch ms when the task was created. */
  createdAt: number;
  /** Lifecycle: open tasks show on the home cards; done tasks hide. */
  status: 'open' | 'done';
}

/** The in-flight timer state (v4), persisted to survive going home or
 *  closing the app. The timer stays wall-clock-accurate across resume
 *  because endTimestamp is absolute. */
export interface ActiveSessionRow {
  /** Fixed key 'current' — a single record per device. */
  key: string;
  taskText: string;
  /** Breakdown steps (already de-masked, display-ready). */
  steps: Array<{ text: string; estimatedMinutes: number }>;
  /** 0-based index of the running step. */
  stepIndex: number;
  /** Absolute epoch-ms when the timer ends (timer.ts computes from this). */
  endTimestamp: number;
  /** Epoch ms when the step session started (stall window + actualMinutes). */
  startedAt: number;
  /** Breakdown source. */
  source: 'llm' | 'fallback';
  /** True when the user chose "Put it on hold" (timer intent suspended). */
  held: boolean;
  /** Next step index for the steps rail (completed prefix). */
  nextStepIndex: number;
}

/** One focus session on one step of one task. This row *is* the diary. */
export interface SessionRow {
  /** Auto-increment key from IndexedDB. */
  id?: number;
  /** Epoch ms when the session started (check-in + timer start). */
  startedAt: number;
  /** Hour of day (0-23) at session start; denormalized for fast bucketing. */
  hourOfDay: number;
  /** Energy level chosen at check-in. */
  energy: EnergyLevel;
  /** Raw task text as the user typed it. Stored locally in IndexedDB only;
   *  masking happens solely on the LLM egress path, never in storage. */
  taskText: string;
  /** Index of the step this session targeted (0-based). */
  stepIndex: number;
  /** Step title as generated (already de-masked for display). */
  stepText: string;
  /** LLM's estimated minutes for this step, if known. */
  estimatedMinutes?: number;
  /** Epoch ms when the timer ends. The timer is always computed from this. */
  endTimestamp?: number;
  /** Wall-clock minutes actually spent (filled at outcome). */
  actualMinutes?: number;
  /** Outcome chosen by the user. */
  outcome?: Outcome;
  /** Optional obstacle tag chosen at outcome. */
  obstacle?: Obstacle;
  /** Total stall seconds accumulated during "I'm Stuck" rescues. */
  stallSeconds?: number;
  /** Reasons tapped across "I'm Stuck" rescues in this session. */
  stallReasons?: StallReason[];
  /** Total number of steps generated for the task. */
  stepCount?: number;
  /** True when the step was shrunk by a rescue (micro-action). */
  wasRescued?: boolean;
  /** True for Demo Mode seed rows. Real user rows NEVER have this set, so
   *  toggling Demo Mode deletes only simulated data and never real history. */
  simulated?: boolean;
}

/** Key-value metadata (e.g. demo mode flag, profile cache). */
export interface MetaRow {
  key: string;
  value: string;
}
