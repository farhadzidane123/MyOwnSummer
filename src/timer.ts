/**
 * Anchor — timestamp-based timer.
 * Rule 3: store endTimestamp (epoch ms); remaining time is recomputed on
 * every tick/render, so backgrounding the tab or switching apps never
 * drifts or freezes the countdown.
 */

import { useEffect, useRef, useState } from 'react';

/** Milliseconds remaining, derived purely from the wall clock. */
export function remainingMs(endTimestamp: number, now = Date.now()): number {
  return Math.max(0, endTimestamp - now);
}

export function formatRemaining(ms: number): string {
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * A timer that ticks from the system clock, not an accumulator.
 * `endTimestamp` changes -> new countdown; tab hidden -> still correct,
 * because the next visible tick recomputes from Date.now().
 */
export function useTimestampTimer(endTimestamp: number | null): {
  remainingMs: number;
  running: boolean;
} {
  const [now, setNow] = useState(() => Date.now());
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (endTimestamp === null) return;
    // Recompute on visibility change so returning to the tab snaps to truth.
    const onVisible = () => setNow(Date.now());
    document.addEventListener('visibilitychange', onVisible);
    intervalRef.current = setInterval(() => setNow(Date.now()), 250);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [endTimestamp]);

  if (endTimestamp === null) return { remainingMs: 0, running: false };
  const remaining = remainingMs(endTimestamp, now);
  return { remainingMs: remaining, running: remaining > 0 };
}
