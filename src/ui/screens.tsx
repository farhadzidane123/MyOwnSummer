import { useCallback, useRef, useState } from 'react';
import type { JSX } from 'react';
import type { BehavioralProfile } from '../profile/behavioralProfile';
import type { EnergyLevel, Obstacle, Outcome, SessionRow, StallReason } from '../db/schema';
import { streamBreakdown, type GeneratedStep } from '../llm/breakdown';
import { formatRemaining, remainingMs, useTimestampTimer } from '../timer';

export type Screen =
  | { name: 'checkin' }
  | { name: 'task' }
  | { name: 'steps'; taskText: string; steps: GeneratedStep[]; source: 'llm' | 'fallback' }
  | { name: 'timer'; taskText: string; steps: GeneratedStep[]; stepIndex: number; endTimestamp: number; source: 'llm' | 'fallback' }
  | { name: 'outcome'; taskText: string; steps: GeneratedStep[]; stepIndex: number; endTimestamp: number; startedAt: number; source: 'llm' | 'fallback'; stallSeconds: number; stallReasons: StallReason[] };

const RESCUE_SECONDS = 120; // the 2-minute micro-action

export function CheckinScreen({ onPick }: { onPick: (e: EnergyLevel) => void }): JSX.Element {
  const options: Array<{ value: EnergyLevel; label: string; hint: string }> = [
    { value: 'low', label: 'Low', hint: 'running on fumes' },
    { value: 'medium', label: 'Medium', hint: 'okay, could focus' },
    { value: 'high', label: 'High', hint: 'ready to go' },
  ];
  return (
    <div className="px-4 py-10">
      <h1 className="text-xl font-semibold">How's your energy right now?</h1>
      <p className="mt-1 text-sm text-stone-400">One tap. That's the whole check-in.</p>
      <div className="mt-6 space-y-3">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => onPick(o.value)}
            className="w-full rounded-2xl bg-stone-800 px-5 py-4 text-left active:bg-stone-700"
          >
            <div className="text-lg font-medium">{o.label}</div>
            <div className="text-sm text-stone-400">{o.hint}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

export function TaskScreen({
  energy,
  profile,
  onSubmit,
  streaming,
}: {
  energy: EnergyLevel;
  profile: BehavioralProfile;
  onSubmit: (taskText: string) => void;
  streaming: boolean;
}): JSX.Element {
  const [value, setValue] = useState('');
  return (
    <div className="px-4 py-10">
      <h1 className="text-xl font-semibold">What's the one task?</h1>
      <p className="mt-1 text-sm text-stone-400">
        Just one. We'll break it into steps sized for {energy} energy.
      </p>
      <form
        className="mt-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) onSubmit(value.trim());
        }}
      >
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="e.g. do my assignment"
          className="w-full rounded-2xl bg-stone-800 px-4 py-4 text-lg outline-none placeholder:text-stone-600 focus:ring-2 focus:ring-stone-500"
        />
        <button
          type="submit"
          disabled={streaming || !value.trim()}
          className="mt-4 w-full rounded-2xl bg-stone-100 px-5 py-4 text-lg font-semibold text-stone-900 disabled:opacity-40"
        >
          {streaming ? 'Breaking it down…' : 'Break it down'}
        </button>
      </form>
    </div>
  );
}

export function StepsScreen({
  screen,
  onStart,
}: {
  screen: Extract<Screen, { name: 'steps' }>;
  onStart: (stepIndex: number) => void;
}): JSX.Element {
  const first = screen.steps[0];
  return (
    <div className="px-4 py-10">
      <h1 className="text-xl font-semibold">Here's your first step</h1>
      <p className="mt-1 text-sm text-stone-400">
        {first ? `${first.estimatedMinutes} min · one thing at a time` : '…'}
      </p>
      {first && (
        <button
          type="button"
          onClick={() => onStart(0)}
          className="mt-6 w-full rounded-2xl bg-stone-100 px-5 py-5 text-left text-lg font-semibold text-stone-900"
        >
          {first.text}
          <div className="text-sm font-normal text-stone-500">Tap to start the timer</div>
        </button>
      )}
      {screen.source === 'fallback' && (
        <p className="mt-3 text-xs text-amber-400">
          Offline steps used — the AI breakdown was unavailable.
        </p>
      )}
    </div>
  );
}

export function TimerScreen({
  screen,
  onStuck,
  stallSeconds,
  stallReasons,
  onFinish,
}: {
  screen: Extract<Screen, { name: 'timer' }>;
  onStuck: (reason: StallReason) => void;
  stallSeconds: number;
  stallReasons: StallReason[];
  onFinish: () => void;
}): JSX.Element {
  const { remainingMs: remaining } = useTimestampTimer(screen.endTimestamp);
  const step = screen.steps[screen.stepIndex];
  return (
    <div className="px-4 py-10">
      <div className="text-center">
        <div className="text-xs uppercase tracking-wide text-stone-500">
          Step {screen.stepIndex + 1} of {screen.steps.length}
        </div>
        <div className="mt-2 text-6xl font-bold tabular-nums">{formatRemaining(remaining)}</div>
        <div className="mx-auto mt-4 max-w-sm text-stone-300">{step?.text}</div>
      </div>

      <div className="mt-10 space-y-3">
        <button
          type="button"
          onClick={onFinish}
          className="w-full rounded-2xl bg-emerald-600 px-5 py-4 text-lg font-semibold"
        >
          I'm done with this step
        </button>
        <details className="rounded-2xl bg-stone-800 px-5 py-4">
          <summary className="cursor-pointer text-lg font-medium text-amber-300">
            I'm stuck{stallSeconds > 0 ? ` (${Math.round(stallSeconds / 60)} min stalled)` : ''}
          </summary>
          <p className="mt-2 text-sm text-stone-400">One tap — why?</p>
          <div className="mt-3 space-y-2">
            {(['too_big', 'distracted', 'unclear'] as StallReason[]).map((reason) => (
              <button
                key={reason}
                type="button"
                onClick={() => onStuck(reason)}
                className="w-full rounded-xl bg-stone-700 px-4 py-3 text-left text-stone-100"
              >
                {reason === 'too_big'
                  ? 'Feels too big'
                  : reason === 'distracted'
                    ? 'Got distracted'
                    : 'Not sure what to do'}
              </button>
            ))}
          </div>
          {stallReasons.length > 0 && (
            <p className="mt-2 text-xs text-stone-500">
              Rescue shrinks this step to a 2-minute micro-action.
            </p>
          )}
        </details>
      </div>
    </div>
  );
}

export function OutcomeScreen({
  screen,
  onLog,
}: {
  screen: Extract<Screen, { name: 'outcome' }>;
  onLog: (outcome: Outcome, obstacle?: Obstacle) => void;
}): JSX.Element {
  return (
    <div className="px-4 py-10">
      <h1 className="text-xl font-semibold">How did the step go?</h1>
      <p className="mt-1 text-sm text-stone-400">One tap — that's the whole diary.</p>
      <div className="mt-6 space-y-3">
        {(['done', 'partly_done', 'skipped'] as Outcome[]).map((o) => (
          <button
            key={o}
            type="button"
            onClick={() => onLog(o)}
            className="w-full rounded-2xl bg-stone-800 px-5 py-4 text-lg font-medium active:bg-stone-700"
          >
            {o === 'done' ? 'Done' : o === 'partly_done' ? 'Partly done' : 'Skipped it'}
          </button>
        ))}
      </div>
      <p className="mt-6 text-xs uppercase tracking-wide text-stone-500">Optional: what blocked you?</p>
      <div className="mt-2 grid grid-cols-2 gap-2">
        {(['too_big', 'distracted', 'unclear', 'tired', 'interrupted', 'no_time'] as Obstacle[]).map(
          (ob) => (
            <button
              key={ob}
              type="button"
              onClick={() => onLog('done', ob)}
              className="rounded-xl bg-stone-800/60 px-3 py-2 text-sm text-stone-300"
            >
              {ob.replace('_', ' ')}
            </button>
          ),
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Flow controller wiring the screens to the store
// ---------------------------------------------------------------------------

export function useAnchorFlow(profile: BehavioralProfile, addRow: (r: SessionRow) => Promise<void>) {
  const [screen, setScreen] = useState<Screen>({ name: 'checkin' });
  const [energy, setEnergy] = useState<EnergyLevel>('medium');
  const [streaming, setStreaming] = useState(false);
  const [stallSeconds, setStallSeconds] = useState(0);
  const [stallReasons, setStallReasons] = useState<StallReason[]>([]);
  const [rescueUsed, setRescueUsed] = useState(false);
  const stallStartRef = useRef<number | null>(null);

  const pickEnergy = useCallback((e: EnergyLevel) => {
    setEnergy(e);
    setScreen({ name: 'task' });
  }, []);

  const submitTask = useCallback(
    async (taskText: string) => {
      setStreaming(true);
      const result = await streamBreakdown({ taskText, energy, profile });
      setStreaming(false);
      setScreen({ name: 'steps', taskText, steps: result.steps, source: result.source });
    },
    [energy, profile],
  );

  const startStep = useCallback(
    (stepIndex: number) => {
      const steps = (screen as Extract<Screen, { name: 'steps' }>).steps;
      const taskText = (screen as Extract<Screen, { name: 'steps' }>).taskText;
      const source = (screen as Extract<Screen, { name: 'steps' }>).source;
      const step = steps[stepIndex];
      const estimated = step ? step.estimatedMinutes * Math.max(1, profile.timeEstimationMultiplier) : 5;
      const endTimestamp = Date.now() + estimated * 60_000;
      setScreen({ name: 'timer', taskText, steps, stepIndex, endTimestamp, source });
    },
    [screen, profile.timeEstimationMultiplier],
  );

  const stuck = useCallback(
    (reason: StallReason) => {
      // Record stall start; reason captured immediately (1-tap rule).
      if (stallStartRef.current === null) stallStartRef.current = Date.now();
      setStallReasons((prev) => [...prev, reason]);
      setScreen((prev) => {
        if (prev.name !== 'timer') return prev;
        // Shrink ONLY the current step into a 2-minute micro-action.
        const steps = [...prev.steps];
        const cur = steps[prev.stepIndex];
        if (cur) {
          steps[prev.stepIndex] = {
            ...cur,
            text: `Micro-step: ${cur.text.replace(/^Micro-step: /, '').split('.')[0] ?? cur.text} — just start, 2 minutes only`,
            estimatedMinutes: 2,
          };
        }
        return { ...prev, steps, endTimestamp: Date.now() + RESCUE_SECONDS * 1000 };
      });
      setRescueUsed(true);
    },
    [],
  );

  const finishStep = useCallback(() => {
    if (stallStartRef.current !== null) {
      setStallSeconds(Math.round((Date.now() - stallStartRef.current) / 1000));
      stallStartRef.current = null;
    }
    setScreen((prev) => {
      if (prev.name !== 'timer') return prev;
      return { ...prev, name: 'outcome', startedAt: Date.now(), stallSeconds, stallReasons };
    });
  }, [stallSeconds, stallReasons]);

  const logOutcome = useCallback(
    async (outcome: Outcome, obstacle?: Obstacle) => {
      if (screen.name !== 'outcome') return;
      const estimated = screen.steps[screen.stepIndex]?.estimatedMinutes ?? 5;
      await addRow({
        startedAt: screen.startedAt,
        hourOfDay: new Date(screen.startedAt).getHours(),
        energy,
        taskText: screen.taskText,
        stepIndex: screen.stepIndex,
        stepText: screen.steps[screen.stepIndex]?.text ?? '',
        estimatedMinutes: estimated,
        endTimestamp: screen.endTimestamp,
        actualMinutes: Math.max(
          1,
          Math.round(
            (Date.now() - screen.startedAt) / 60_000,
          ),
        ),
        outcome,
        obstacle,
        stallSeconds,
        stallReasons,
        stepCount: screen.steps.length,
        wasRescued: rescueUsed,
      });
      // Back to the top of the loop: 1-tap check-in again.
      setStallSeconds(0);
      setStallReasons([]);
      setRescueUsed(false);
      setScreen({ name: 'checkin' });
    },
    [screen, energy, addRow, stallSeconds, stallReasons, rescueUsed],
  );

  return {
    screen,
    energy,
    streaming,
    stallSeconds,
    stallReasons,
    pickEnergy,
    submitTask,
    startStep,
    stuck,
    finishStep,
    logOutcome,
  };
}

export { remainingMs };
