import type { JSX } from 'react';
import type { BehavioralProfile } from '../profile/behavioralProfile';
import type { DemoState } from '../store';
import type { OutboundPayload } from '../privacy/masking';
import type { SessionRow } from '../db/schema';

/** Wireframe-inspired helpers shared across screens. */

function isSameDay(a: number, b: number): boolean {
  const da = new Date(a);
  const db = new Date(b);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

export function greetingFor(hour: number): string {
  if (hour < 5) return 'Still up?';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** Week strip: M–S with dates, today circled, a dot under days with
 *  finished sessions. Quiet progress, no streak shame. Each day is
 *  tappable and opens the read-only day view. */
export function WeekStrip({
  rows,
  onPickDay,
}: {
  rows: SessionRow[];
  /** (dayStartTimestamp) — midnight of the tapped day. */
  onPickDay: (dayStart: number) => void;
}): JSX.Element {
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7)); // 0 = Monday
  const labels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const activeDays = new Set(
    rows
      .filter((r) => r.outcome !== undefined)
      .map((r) => new Date(r.startedAt).toDateString()),
  );
  const todayStr = now.toDateString();
  return (
    <div className="mt-6 flex justify-between">
      {labels.map((label, i) => {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        const isToday = d.toDateString() === todayStr;
        const active = activeDays.has(d.toDateString());
        const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        const future = dayStart > now.getTime();
        return (
          <div key={`${label}-${i}`} className="flex flex-col items-center gap-1">
            <div className="text-xs text-coolslate">{label}</div>
            <button
              type="button"
              onClick={() => onPickDay(dayStart)}
              disabled={future}
              aria-label={`View ${d.toDateString()}`}
              className={`flex h-8 w-8 items-center justify-center rounded-full text-sm tabular-nums active:scale-95 ${
                isToday
                  ? 'bg-teal font-semibold text-cloud'
                  : active
                    ? 'font-medium text-ink hover:bg-ice'
                    : 'text-coolslate hover:bg-ice'
              } ${future ? 'opacity-30' : ''}`}
            >
              {d.getDate()}
            </button>
            <div className={`h-1 w-1 rounded-full ${active ? 'bg-teal' : 'bg-transparent'}`} />
          </div>
        );
      })}
    </div>
  );
}

export function Header({
  demoState,
  demoBusy,
  onToggleDemo,
  onInspect,
  onBack,
  canGoBack,
  onHome,
  canGoHome,
}: {
  demoState: DemoState;
  demoBusy: boolean;
  onToggleDemo: () => void;
  onInspect: () => void;
  /** Step back one screen in the flow (e.g. wrong energy picked). */
  onBack: () => void;
  canGoBack: boolean;
  /** Jump to home; an active timer first asks keep-running/hold. */
  onHome: () => void;
  canGoHome: boolean;
}): JSX.Element {
  return (
    <header className="flex items-center justify-between gap-2 px-4 pt-4">
      <div className="flex items-baseline gap-2">
        {canGoBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-cloud text-ink"
          >
            ←
          </button>
        )}
        {canGoHome && (
          <button
            type="button"
            onClick={onHome}
            aria-label="Home"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-cloud text-ink"
          >
            ⌂
          </button>
        )}
        <span className="text-lg font-bold tracking-tight">⚓ Anchor</span>
        {demoState === 'day14' && (
          <span className="rounded-full bg-amber-soft/15 px-2 py-0.5 text-xs text-amber-soft">
            Simulated 14-day history
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onInspect}
          className="rounded-lg bg-cloud px-3 py-1.5 text-xs text-coolslate"
        >
          Privacy Inspector
        </button>
        <button
          type="button"
          onClick={onToggleDemo}
          disabled={demoBusy}
          className="rounded-lg bg-cloud px-3 py-1.5 text-xs font-medium text-ink disabled:opacity-40"
        >
          {demoBusy
            ? 'Switching…'
            : demoState === 'day14'
              ? 'Demo Mode: On'
              : 'Demo Mode: Off'}
        </button>
      </div>
    </header>
  );
}

export function AdaptedPill({ profile }: { profile: BehavioralProfile }): JSX.Element | null {
  if (profile.adaptations.length === 0) return null;
  return (
    <div className="mx-4 mt-3 rounded-xl border border-teal/40 bg-teal/10 p-3">
      <div className="text-xs font-semibold uppercase tracking-wide text-teal">
        Adapted for you
      </div>
      <ul className="mt-1 space-y-1">
        {profile.adaptations.map((a) => (
          <li key={a} className="text-sm leading-snug text-ink">
            {a}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Quiet "today" stats: steps finished today + task progress donut.
 *  Wireframe-inspired, but no XP/levels — streak pressure is a known
 *  reason ADHD users quit apps. */
export function TodayStats({ rows }: { rows: SessionRow[] }): JSX.Element {
  const today = rows.filter((r) => isSameDay(r.startedAt, Date.now()));
  const doneToday = today.filter((r) => r.outcome === 'done').length;
  const startedToday = today.filter((r) => r.outcome !== undefined).length;
  // Task-level completion: fraction of sessions that ended done.
  const tasks = new Map<string, { done: number; total: number }>();
  for (const r of today) {
    if (r.outcome === undefined) continue;
    const t = tasks.get(r.taskText) ?? { done: 0, total: 0 };
    t.total += 1;
    if (r.outcome === 'done') t.done += 1;
    tasks.set(r.taskText, t);
  }
  let finished = 0;
  let total = 0;
  for (const t of tasks.values()) {
    if (t.done > 0) finished += 1;
    total += 1;
  }
  const pct = total === 0 ? 0 : Math.round((finished / total) * 100);
  const C = 2 * Math.PI * 34;
  return (
    <div className="mt-6 grid grid-cols-2 gap-2">
      <div className="rounded-xl bg-cloud px-3 py-3">
        <div className="text-2xl font-semibold tabular-nums text-ink">{doneToday}</div>
        <div className="text-xs text-coolslate">
          step{doneToday === 1 ? '' : 's'} finished today
        </div>
        {startedToday > doneToday && (
          <div className="mt-1 text-xs text-coolslate">{startedToday - doneToday} in progress</div>
        )}
      </div>
      <div className="flex items-center gap-3 rounded-xl bg-cloud px-3 py-3">
        <svg viewBox="0 0 80 80" className="h-16 w-16 -rotate-90 shrink-0">
          <circle cx="40" cy="40" r="34" fill="none" stroke="#dce3ea" strokeWidth="10" />
          <circle
            cx="40"
            cy="40"
            r="34"
            fill="none"
            stroke="#2b7a9b"
            strokeWidth="10"
            strokeLinecap="round"
            strokeDasharray={C}
            strokeDashoffset={C * (1 - pct / 100)}
          />
        </svg>
        <div>
          <div className="text-2xl font-semibold tabular-nums text-ink">{pct}%</div>
          <div className="text-xs text-coolslate">
            {total === 0 ? 'no tasks yet' : `${finished} of ${total} tasks today`}
          </div>
        </div>
      </div>
    </div>
  );
}

export function ProfileMetrics({ profile }: { profile: BehavioralProfile }): JSX.Element {
  // Plain language, not debug output (2.2 win 2): "Time multiplier 1.5x"
  // reads like telemetry; "You take ~1.5x your estimates" says what it means
  // for the user. Null metrics render nothing rather than a fake "—".
  const lines: string[] = [];
  const m = profile.timeEstimationMultiplier;
  if (m > 1) lines.push(`You take ~${m}x as long as you estimate`);
  else if (m < 1) lines.push(`You finish ~${(1 / m).toFixed(1)}x faster than you estimate`);
  lines.push(`You keep momentum for about ${profile.stallThreshold} steps`);
  if (profile.topLowEnergyBlocker) {
    lines.push(
      `On low-energy days: ${BLOCKER_COPY[profile.topLowEnergyBlocker as keyof typeof BLOCKER_COPY] ?? profile.topLowEnergyBlocker}`,
    );
  }
  if (profile.bestTimeOfDay !== null) {
    lines.push(`Best around ${formatHour(profile.bestTimeOfDay)}`);
  }
  return (
    <div className="mx-4 mt-4 rounded-xl bg-ice/40 px-4 py-3">
      <ul className="space-y-1">
        {lines.map((l) => (
          <li key={l} className="text-sm leading-snug text-coolslate">
            {l}
          </li>
        ))}
      </ul>
      <div className="mt-2 text-xs text-coolslate">
        {profile.sessionCount} session{profile.sessionCount === 1 ? '' : 's'} · computed live on
        this device
      </div>
    </div>
  );
}

const BLOCKER_COPY: Record<string, string> = {
  too_big: 'steps feel too big',
  distracted: 'distraction wins',
  unclear: 'the next action is unclear',
  tired: 'running on empty',
  interrupted: 'interruptions break the run',
  no_time: 'time runs out',
};

function formatHour(hour: number): string {
  const h = ((hour % 12) + 12) % 12 || 12;
  const ampm = hour < 12 ? 'am' : 'pm';
  return `${h}${ampm}`;
}

export function PrivacyInspectorModal({
  payload,
  onClose,
}: {
  payload: OutboundPayload | null;
  onClose: () => void;
}): JSX.Element | null {
  if (!payload) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/60 p-0 sm:items-center sm:p-6">
      <div className="max-h-[80vh] w-full overflow-auto rounded-t-2xl bg-mist p-4 sm:rounded-2xl">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-base font-semibold">Privacy Inspector</h2>
          <button type="button" onClick={onClose} className="text-sm text-coolslate">
            Close
          </button>
        </div>
        <p className="mb-3 text-xs text-coolslate">
          Exact payload that would leave this device. Best-effort masking; originals stay local
          and are restored on return.
        </p>
        <pre className="overflow-auto rounded-xl bg-ink p-3 text-xs leading-relaxed text-ink">
          {JSON.stringify(payload, null, 2)}
        </pre>
      </div>
    </div>
  );
}


