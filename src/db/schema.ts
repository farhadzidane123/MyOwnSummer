/**
 * Anchor — IndexedDB schema, storage layer, and core domain types.
 * Rule: all user data lives here, on-device. No server database, ever.
 */

// ---------------------------------------------------------------------------
// Core enums (persisted as plain strings in IndexedDB)
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Domain rows
// ---------------------------------------------------------------------------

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
}

/** Key-value metadata (e.g. demo mode flag, profile cache). */
export interface MetaRow {
  key: string;
  value: string;
}

// ---------------------------------------------------------------------------
// Database definition
// ---------------------------------------------------------------------------

export const DB_NAME = 'anchor-db';
export const DB_VERSION = 1;

export const STORE_SESSIONS = 'sessions';
export const STORE_META = 'meta';

export interface AnchorDB extends IDBDatabase {
  // structural marker so the OpenDB result is contextually typed
  readonly _anchorBrand?: never;
}

export function openDB(): Promise<AnchorDB> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        const store = db.createObjectStore(STORE_SESSIONS, {
          keyPath: 'id',
          autoIncrement: true,
        });
        // Demo Mode queries recent rows constantly; startedAt is the hot index.
        store.createIndex('startedAt', 'startedAt');
        store.createIndex('hourOfDay', 'hourOfDay');
        store.createIndex('energy', 'energy');
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result as AnchorDB);
    req.onerror = () => reject(req.error);
  });
}

// ---------------------------------------------------------------------------
// Small typed promise helpers over IDB (no external dependency)
// ---------------------------------------------------------------------------

function tx<T>(
  db: AnchorDB,
  store: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = run(transaction.objectStore(store));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txAll<T>(
  db: AnchorDB,
  store: string,
  run: (store: IDBObjectStore) => IDBRequest<T[]>,
): Promise<T[]> {
  return tx<T[]>(db, store, 'readonly', run);
}

// ---------------------------------------------------------------------------
// Session CRUD
// ---------------------------------------------------------------------------

export function putSession(db: AnchorDB, row: SessionRow): Promise<number> {
  return tx<number>(
    db,
    STORE_SESSIONS,
    'readwrite',
    (s) => s.put(row) as unknown as IDBRequest<number>,
  );
}

export async function addSession(db: AnchorDB, row: SessionRow): Promise<SessionRow> {
  const id = await tx<number>(
    db,
    STORE_SESSIONS,
    'readwrite',
    (s) => s.add(row) as unknown as IDBRequest<number>,
  );
  return { ...row, id };
}

export function getSessions(db: AnchorDB): Promise<SessionRow[]> {
  return txAll<SessionRow>(db, STORE_SESSIONS, (s) => s.getAll() as IDBRequest<SessionRow[]>);
}

export function clearSessions(db: AnchorDB): Promise<undefined> {
  return tx<undefined>(db, STORE_SESSIONS, 'readwrite', (s) => s.clear());
}

export function getSession(id: number, db: AnchorDB): Promise<SessionRow | undefined> {
  return tx<SessionRow | undefined>(db, STORE_SESSIONS, 'readonly', (s) => s.get(id));
}

// ---------------------------------------------------------------------------
// Meta (Demo Mode flag etc.)
// ---------------------------------------------------------------------------

export async function getMeta(db: AnchorDB, key: string): Promise<string | undefined> {
  const row = await tx<MetaRow | undefined>(db, STORE_META, 'readonly', (s) => s.get(key));
  return row?.value;
}

export function setMeta(db: AnchorDB, key: string, value: string): Promise<IDBValidKey> {
  return tx<IDBValidKey>(db, STORE_META, 'readwrite', (s) => s.put({ key, value }));
}
