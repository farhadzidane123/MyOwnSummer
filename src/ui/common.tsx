import type { JSX } from 'react';
import type { BehavioralProfile } from '../profile/behavioralProfile';
import type { DemoState } from '../store';
import type { OutboundPayload } from '../privacy/masking';

export function Header({
  demoState,
  demoBusy,
  onToggleDemo,
  onInspect,
}: {
  demoState: DemoState;
  demoBusy: boolean;
  onToggleDemo: () => void;
  onInspect: () => void;
}): JSX.Element {
  return (
    <header className="flex items-center justify-between gap-2 px-4 pt-4">
      <div className="flex items-baseline gap-2">
        <span className="text-lg font-bold tracking-tight">⚓ Anchor</span>
        {demoState === 'day14' && (
          <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-xs text-amber-300">
            Simulated 14-day history
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onInspect}
          className="rounded-lg bg-stone-800 px-3 py-1.5 text-xs text-stone-300"
        >
          Privacy Inspector
        </button>
        <button
          type="button"
          onClick={onToggleDemo}
          disabled={demoBusy}
          className="rounded-lg bg-stone-800 px-3 py-1.5 text-xs font-medium text-stone-200 disabled:opacity-40"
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
    <div className="mx-4 mt-3 rounded-xl border border-emerald-700/50 bg-emerald-900/30 p-3">
      <div className="text-xs font-semibold uppercase tracking-wide text-emerald-400">
        Adapted for you
      </div>
      <ul className="mt-1 space-y-1">
        {profile.adaptations.map((a) => (
          <li key={a} className="text-sm leading-snug text-emerald-100">
            {a}
          </li>
        ))}
      </ul>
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
    <div className="mx-4 mt-4 rounded-xl bg-stone-800/40 px-4 py-3">
      <ul className="space-y-1">
        {lines.map((l) => (
          <li key={l} className="text-sm leading-snug text-stone-300">
            {l}
          </li>
        ))}
      </ul>
      <div className="mt-2 text-xs text-stone-500">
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
      <div className="max-h-[80vh] w-full overflow-auto rounded-t-2xl bg-stone-900 p-4 sm:rounded-2xl">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-base font-semibold">Privacy Inspector</h2>
          <button type="button" onClick={onClose} className="text-sm text-stone-400">
            Close
          </button>
        </div>
        <p className="mb-3 text-xs text-stone-400">
          Exact payload that would leave this device. Best-effort masking; originals stay local
          and are restored on return.
        </p>
        <pre className="overflow-auto rounded-xl bg-stone-950 p-3 text-xs leading-relaxed text-stone-200">
          {JSON.stringify(payload, null, 2)}
        </pre>
      </div>
    </div>
  );
}
