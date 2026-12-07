import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import type { BehavioralProfile } from '../profile/behavioralProfile';
import type { DemoState } from '../store';
import type { OutboundPayload } from '../privacy/masking';
import type { SessionRow } from '../db/schema';

export function greetingFor(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** Quiet week strip: M–S with dates, today circled, a dot under days with
 *  finished sessions. Quiet progress, no streak shame. */
export function WeekStrip({
  rows,
  onPickDay,
  selectedDayStart,
}: {
  rows: SessionRow[];
  onPickDay: (dayStart: number) => void;
  selectedDayStart?: number;
}): JSX.Element {
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  const labels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const activeDays = new Set(
    rows
      .filter((r) => r.outcome !== undefined)
      .map((r) => new Date(r.startedAt).toDateString()),
  );
  const todayStr = now.toDateString();

  return (
    <div className="flex justify-between">
      {labels.map((label, i) => {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        const isToday = d.toDateString() === todayStr;
        const active = activeDays.has(d.toDateString());
        const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        const isSelected = selectedDayStart === dayStart;
        const future = dayStart > now.getTime();
        return (
          <div key={`${label}-${i}`} className="flex flex-col items-center gap-1">
            <div className="text-xs text-coolslate">{label}</div>
            <button
              type="button"
              onClick={() => onPickDay(dayStart)}
              disabled={future}
              aria-label={`View ${d.toDateString()}`}
              aria-current={isToday ? 'date' : undefined}
              className={`flex h-10 w-10 items-center justify-center rounded-full text-sm tabular-nums active:scale-95 ${
                isToday
                  ? 'bg-teal font-semibold text-cloud'
                  : isSelected
                    ? 'bg-teal/15 font-semibold text-teal ring-2 ring-teal'
                    : active
                      ? 'font-medium text-ink hover:bg-ice'
                      : 'text-coolslate hover:bg-ice'
              } ${future ? 'opacity-30' : ''}`}
            >
              {d.getDate()}
            </button>
            <div className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-teal' : 'bg-transparent'}`} />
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
  onOpenInsights,
  onBack,
  canGoBack,
  onHome,
  canGoHome,
}: {
  demoState: DemoState;
  demoBusy: boolean;
  onToggleDemo: () => void;
  onInspect: () => void;
  onOpenInsights: () => void;
  onBack: () => void;
  canGoBack: boolean;
  onHome: () => void;
  canGoHome: boolean;
}): JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  return (
    <header className="flex items-center justify-between gap-2 px-4 pt-4">
      <div className="flex items-center gap-2">
        {canGoBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-cloud text-ink active:bg-ice"
          >
            ←
          </button>
        )}
        {canGoHome && (
          <button
            type="button"
            onClick={onHome}
            aria-label="Home"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-cloud text-ink active:bg-ice"
          >
            ⌂
          </button>
        )}
        <span className="flex items-center gap-1.5 text-lg font-bold tracking-tight text-ink">
          <svg
            width={18}
            height={18}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="text-teal"
            aria-hidden
          >
            <circle cx="12" cy="5" r="3" />
            <line x1="12" x2="12" y1="22" y2="8" />
            <path d="M5 12H2a10 10 0 0 0 20 0h-3" />
          </svg>
          Anchor
        </span>
      </div>

      {/* Dev, demo, and full stats live quietly behind one menu button. */}
      <div ref={menuRef} className="relative">
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          aria-label="More options"
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          className="relative flex h-10 w-10 items-center justify-center rounded-full bg-cloud text-coolslate hover:text-ink"
        >
          <svg
            width={18}
            height={18}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <circle cx="12" cy="12" r="1" />
            <circle cx="19" cy="12" r="1" />
            <circle cx="5" cy="12" r="1" />
          </svg>
          {demoState === 'day14' && (
            <span
              aria-hidden
              className="absolute right-2 top-2 h-2 w-2 rounded-full bg-amber-soft"
            />
          )}
        </button>

        {menuOpen && (
          <div
            role="menu"
            className="absolute right-0 top-12 z-20 w-56 overflow-hidden rounded-2xl border border-mist bg-white shadow-lg"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onOpenInsights();
              }}
              className="block w-full px-4 py-3 text-left text-sm text-ink hover:bg-cloud"
            >
              What Anchor has noticed
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onInspect();
              }}
              className="block w-full border-t border-mist px-4 py-3 text-left text-sm text-ink hover:bg-cloud"
            >
              Privacy inspector
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={demoBusy}
              onClick={() => {
                setMenuOpen(false);
                onToggleDemo();
              }}
              className="flex w-full items-center justify-between border-t border-mist px-4 py-3 text-left text-sm text-ink hover:bg-cloud disabled:opacity-40"
            >
              <span>Demo history</span>
              <span className="text-xs font-medium text-teal">
                {demoBusy ? '…' : demoState === 'day14' ? 'On' : 'Off'}
              </span>
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

/** One quiet, contextual line instead of a 4-line telemetry card.
 *  Appears only when there is something helpful to say right now. */
export function InsightLine({ profile }: { profile: BehavioralProfile }): JSX.Element | null {
  if (profile.sessionCount === 0) return null;

  const hour = new Date().getHours();
  let line: string | null = null;

  if (
    profile.bestTimeOfDay !== null &&
    Math.abs(hour - profile.bestTimeOfDay) <= 2
  ) {
    line = `${periodLabel(profile.bestTimeOfDay)} tend to go well for you.`;
  } else if (profile.stallThreshold <= 2) {
    line = "I'll keep steps extra small today.";
  } else if (profile.timeEstimationMultiplier > 1.15) {
    line = "I've padded the timers a bit so there's no rush.";
  } else if (profile.adaptations[0]) {
    line = profile.adaptations[0];
  }

  if (!line) return null;
  return (
    <p className="px-4 text-center text-xs text-coolslate">{line}</p>
  );
}

function periodLabel(hour: number): string {
  if (hour < 12) return 'Mornings';
  if (hour < 17) return 'Afternoons';
  return 'Evenings';
}

/** Optional detail sheet for users (or judges) who want to see what
 *  Anchor has learned locally. */
export function InsightsModal({
  open,
  profile,
  onClose,
}: {
  open: boolean;
  profile: BehavioralProfile;
  onClose: () => void;
}): JSX.Element | null {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const lines: string[] = [];
  const m = profile.timeEstimationMultiplier;
  if (m > 1.05) lines.push(`Tasks usually take about ${m}× your first guess, so timers get extra breathing room.`);
  else if (m < 0.95) lines.push(`You tend to move faster than your estimates, so timers stay brisk.`);
  lines.push(`Momentum usually holds best in bursts of about ${profile.stallThreshold} steps.`);
  if (profile.topLowEnergyBlocker && BLOCKER_COPY[profile.topLowEnergyBlocker]) {
    lines.push(`When energy dips, ${BLOCKER_COPY[profile.topLowEnergyBlocker]}.`);
  }
  if (profile.bestTimeOfDay !== null) {
    lines.push(`Your strongest window is around ${formatHour(profile.bestTimeOfDay)}.`);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="insights-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end bg-black/50 p-0 sm:items-center sm:justify-center sm:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-h-[80vh] w-full max-w-md overflow-auto rounded-t-2xl bg-mist p-5 sm:rounded-2xl"
      >
        <div className="mb-2 flex items-center justify-between">
          <h2 id="insights-title" className="text-base font-semibold text-ink">
            What Anchor has noticed
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-sm text-coolslate hover:text-ink"
          >
            Close
          </button>
        </div>
        <p className="mb-3 text-xs text-coolslate">
          Learned privately on this device from {profile.sessionCount} session
          {profile.sessionCount === 1 ? '' : 's'}. Nothing leaves your browser.
        </p>
        <ul className="space-y-2 rounded-2xl bg-cloud p-4">
          {lines.map((l) => (
            <li key={l} className="text-sm leading-snug text-ink">
              {l}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const BLOCKER_COPY: Record<string, string> = {
  too_big: 'steps can feel too big',
  distracted: 'distractions pull focus away',
  unclear: 'a fuzzy first action slows things down',
  tired: 'fatigue makes starting harder',
  interrupted: 'interruptions break the run',
  no_time: 'time slips away faster than expected',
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
  useEffect(() => {
    if (!payload) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [payload, onClose]);

  if (!payload) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end bg-black/60 p-0 sm:items-center sm:justify-center sm:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-h-[80vh] w-full max-w-md overflow-auto rounded-t-2xl bg-mist p-4 sm:rounded-2xl"
      >
        <div className="mb-2 flex items-center justify-between">
          <h2 id="privacy-title" className="text-base font-semibold text-ink">
            Privacy Inspector
          </h2>
          <button type="button" onClick={onClose} className="text-sm text-coolslate hover:text-ink">
            Close
          </button>
        </div>
        <p className="mb-3 text-xs text-coolslate">
          Exact payload that would leave this device. Best-effort masking; originals stay local
          and are restored on return.
        </p>
        <pre className="overflow-auto rounded-xl bg-ink p-3 text-xs leading-relaxed text-cloud">
          {JSON.stringify(payload, null, 2)}
        </pre>
      </div>
    </div>
  );
}