/**
 * Regression tests for the IndexedDB write path. The DataError bug (#1):
 * SessionRow objects built as `id: stalledRowRef.current?.id` carry a
 * PRESENT-but-undefined id, which IndexedDB add()/put() reject as an
 * invalid key instead of auto-assigning one. addSession/putSession must
 * strip undefined ids before writing.
 *
 * fake-indexeddb emulates the browser engine, including the strict
 * keyPath evaluation that triggered the real DataError.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import {
  DB_NAME,
  addSession,
  getSessions,
  openDB,
  putSession,
  type AnchorDB,
  type SessionRow,
} from '../src/db/schema';

let db: AnchorDB;

beforeEach(async () => {
  db = await openDB();
});

afterEach(async () => {
  db.close();
  indexedDB.deleteDatabase(DB_NAME);
});

function rowWithUndefinedId(overrides: Partial<SessionRow> = {}): SessionRow {
  const base: SessionRow = {
    startedAt: Date.now(),
    hourOfDay: 12,
    energy: 'medium',
    taskText: 'do my assignment',
    stepIndex: 0,
    stepText: 'Open the doc',
    estimatedMinutes: 2,
    outcome: 'done',
    ...overrides,
  };
  // Re-add the key explicitly so it is PRESENT with value undefined —
  // the exact shape logOutcome produced before the fix.
  (base as unknown as Record<string, unknown>).id = undefined;
  return base;
}

describe('addSession', () => {
  it('auto-assigns an id when the row has id: undefined (regression #1)', async () => {
    const saved = await addSession(db, rowWithUndefinedId());
    expect(saved.id).toBeDefined();
    const all = await getSessions(db);
    expect(all).toHaveLength(1);
    expect(all[0]?.taskText).toBe('do my assignment');
  });
});

describe('putSession', () => {
  it('writes and updates a row with a real id', async () => {
    const saved = await addSession(db, rowWithUndefinedId({ stepText: 'first' }));
    const key = await putSession(db, { ...saved, outcome: 'partly_done' });
    expect(key).toBe(saved.id);
    const all = await getSessions(db);
    expect(all).toHaveLength(1);
    expect(all[0]?.outcome).toBe('partly_done');
  });

  it('inserts (auto-assigns) when handed id: undefined', async () => {
    const key = await putSession(db, rowWithUndefinedId());
    expect(key).toBeGreaterThan(0);
    const all = await getSessions(db);
    expect(all).toHaveLength(1);
  });
});
