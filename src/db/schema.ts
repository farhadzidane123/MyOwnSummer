/**
 * Anchor — IndexedDB schema, storage layer, and core domain types.
 * Rule: all user data lives here, on-device. No server database, ever.
 */

// ---------------------------------------------------------------------------
// Core enums (persisted as plain strings in IndexedDB)
// ---------------------------------------------------------------------------

import type { Obstacle, Outcome, EnergyLevel, StallReason, SessionRow, MetaRow, ProjectRow, TaskRow, ActiveSessionRow } from './types';
export type { Obstacle, Outcome, EnergyLevel, StallReason, SessionRow, MetaRow, ProjectRow, TaskRow, ActiveSessionRow };

// ---------------------------------------------------------------------------
// Database definition
// ---------------------------------------------------------------------------

export const DB_NAME = 'anchor-db';
export const DB_VERSION = 5;

export const STORE_SESSIONS = 'sessions';
export const STORE_META = 'meta';
export const STORE_PROJECTS = 'projects';
export const STORE_TASKS = 'tasks';
/** v4: single-record store holding the in-flight timer state. */
export const STORE_ACTIVE = 'activeSession';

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
        // v2: Demo Mode needs to delete ONLY simulated rows on toggle.
        store.createIndex('simulated', 'simulated');
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
      // v2 upgrade path for existing v1 databases.
      if (db.objectStoreNames.contains(STORE_SESSIONS)) {
        const store = req.transaction?.objectStore(STORE_SESSIONS);
        if (store && !store.indexNames.contains('simulated')) {
          store.createIndex('simulated', 'simulated');
        }
      }
      // v3: projects and their tasks. Fresh install or upgrade from v2 —
      // both just create the (empty) stores; no data transforms needed.
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, {
          keyPath: 'id',
          autoIncrement: true,
        });
      }
      if (!db.objectStoreNames.contains(STORE_TASKS)) {
        const store = db.createObjectStore(STORE_TASKS, {
          keyPath: 'id',
          autoIncrement: true,
        });
        // Open tasks per project is the hot query on the home screen.
        store.createIndex('projectsId', 'projectsId');
        store.createIndex('status', 'status');
      }
      // v4: active-session store for the running/held timer. Single record
      // under a fixed key; works on fresh installs and upgrades alike.
      if (!db.objectStoreNames.contains(STORE_ACTIVE)) {
        db.createObjectStore(STORE_ACTIVE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result as AnchorDB);
    req.onerror = () => reject(req.error);
  });
}

// ---------------------------------------------------------------------------
// Small typed promise helpers over IDB (no external dependency)
// ---------------------------------------------------------------------------

/**
 * Typed transaction helper. Resolves on transaction.oncomplete and rejects
 * on transaction error/abort, so a request whose transaction later aborts
 * (quota errors, version conflicts) can never be treated as success.
 */
function tx<T>(
  db: AnchorDB,
  store: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = run(transaction.objectStore(store));
    let result: T | undefined;
    request.onsuccess = () => {
      result = request.result;
    };
    request.onerror = () => reject(request.error);
    transaction.oncomplete = () => resolve(result as T);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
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
  // Strip a present-but-undefined id: put() with an invalid keyPath value
  // would throw DataError instead of assigning a new key.
  const write: SessionRow = { ...row };
  if (write.id === undefined) delete write.id;
  return tx<number>(
    db,
    STORE_SESSIONS,
    'readwrite',
    (s) => s.put(write) as unknown as IDBRequest<number>,
  );
}

export async function addSession(db: AnchorDB, row: SessionRow): Promise<SessionRow> {
  // Strip a present-but-undefined id: IndexedDB add() treats it as an
  // invalid key (DataError) instead of generating one via autoIncrement.
  const insert: SessionRow = { ...row };
  if (insert.id === undefined) delete insert.id;
  const id = await tx<number>(
    db,
    STORE_SESSIONS,
    'readwrite',
    (s) => s.add(insert) as unknown as IDBRequest<number>,
  );
  return { ...row, id };
}

export function getSessions(db: AnchorDB): Promise<SessionRow[]> {
  return txAll<SessionRow>(db, STORE_SESSIONS, (s) => s.getAll() as IDBRequest<SessionRow[]>);
}

export function clearSessions(db: AnchorDB): Promise<undefined> {
  return tx<undefined>(db, STORE_SESSIONS, 'readwrite', (s) => s.clear());
}

/**
 * Delete ONLY simulated (Demo Mode) rows. Real user history is never touched.
 * Uses the `simulated` index; falls back to a cursor filter when the index
 * is missing (pre-v2 databases).
 */
export async function clearDemoSessions(db: AnchorDB): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE_SESSIONS, 'readwrite');
    const store = transaction.objectStore(STORE_SESSIONS);

    if (store.indexNames.contains('simulated')) {
      // Index path: iterate the (small) simulated subset and delete by key.
      const index = store.index('simulated');
      const cursorReq = index.openCursor(IDBKeyRange.only(1));
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          void cursor.delete();
          cursor.continue();
        }
      };
    } else {
      // Fallback: scan all rows, delete those flagged simulated.
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const row = cursor.value as SessionRow;
          if (row.simulated === true) void cursor.delete();
          cursor.continue();
        }
      };
    }

    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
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

// ---------------------------------------------------------------------------
// Projects & tasks (v3)
// ---------------------------------------------------------------------------

export function getProjects(db: AnchorDB): Promise<ProjectRow[]> {
  return txAll<ProjectRow>(db, STORE_PROJECTS, (s) => s.getAll() as IDBRequest<ProjectRow[]>);
}

export async function addProject(db: AnchorDB, name: string): Promise<ProjectRow> {
  const insert: ProjectRow = { name: name.trim(), createdAt: Date.now() };
  const id = await tx<number>(db, STORE_PROJECTS, 'readwrite', (s) =>
    s.add(insert) as unknown as IDBRequest<number>,
  );
  return { ...insert, id };
}

/** Persist freeform notes on a project (v5). Read-then-put keeps the full
 *  row; an empty string clears the field. */
export async function updateProjectNotes(
  db: AnchorDB,
  id: number,
  notes: string,
): Promise<void> {
  const row = await tx<ProjectRow | undefined>(db, STORE_PROJECTS, 'readonly', (s) => s.get(id));
  if (!row) return;
  await tx<unknown>(db, STORE_PROJECTS, 'readwrite', (s) =>
    s.put({ ...row, notes }) as unknown as IDBRequest<unknown>,
  );
}

/** Delete a project and its tasks. Session rows are history — they stay
 *  untouched, so past focus time remains in the day view and profile
 *  stats even after the project is gone. */
export async function deleteProject(db: AnchorDB, id: number): Promise<void> {
  const allTasks = await getTasks(db);
  const projectTasks = allTasks.filter((t) => t.projectsId === id);
  await Promise.all([
    tx<unknown>(db, STORE_PROJECTS, 'readwrite', (s) =>
      s.delete(id) as unknown as IDBRequest<unknown>,
    ),
    ...projectTasks.map((t) =>
      t.id === undefined
        ? Promise.resolve()
        : tx<unknown>(db, STORE_TASKS, 'readwrite', (s) =>
            s.delete(t.id as number) as unknown as IDBRequest<unknown>,
          ),
    ),
  ]);
}

export function getTasks(db: AnchorDB): Promise<TaskRow[]> {
  return txAll<TaskRow>(db, STORE_TASKS, (s) => s.getAll() as IDBRequest<TaskRow[]>);
}

export async function addTask(db: AnchorDB, task: Omit<TaskRow, 'id' | 'createdAt'>): Promise<TaskRow> {
  const insert: TaskRow = { ...task, title: task.title.trim(), createdAt: Date.now() };
  const id = await tx<number>(db, STORE_TASKS, 'readwrite', (s) =>
    s.add(insert) as unknown as IDBRequest<number>,
  );
  return { ...insert, id };
}

/** Mark a task done (or reopen it) by reading the full row first. */
export async function updateTaskStatus(
  db: AnchorDB,
  id: number,
  status: 'open' | 'done',
): Promise<void> {
  const row = await tx<TaskRow | undefined>(db, STORE_TASKS, 'readonly', (s) => s.get(id));
  if (!row) return;
  await tx<unknown>(db, STORE_TASKS, 'readwrite', (s) =>
    s.put({ ...row, status }) as unknown as IDBRequest<unknown>,
  );
}

/** Rename a task (read-then-put keeps status/projectsId intact). Used
 *  when a pre-filed task's chip is edited before its breakdown starts. */
export async function updateTaskTitle(
  db: AnchorDB,
  id: number,
  title: string,
): Promise<void> {
  const row = await tx<TaskRow | undefined>(db, STORE_TASKS, 'readonly', (s) => s.get(id));
  if (!row) return;
  await tx<unknown>(db, STORE_TASKS, 'readwrite', (s) =>
    s.put({ ...row, title: title.trim() }) as unknown as IDBRequest<unknown>,
  );
}

// ---------------------------------------------------------------------------
// Active session (v4) — the in-flight timer state
// ---------------------------------------------------------------------------

/** Fixed key: one active session per device. */
export const ACTIVE_SESSION_KEY = 'current';

export function getActiveSession(db: AnchorDB): Promise<ActiveSessionRow | undefined> {
  return tx<ActiveSessionRow | undefined>(db, STORE_ACTIVE, 'readonly', (s) =>
    s.get(ACTIVE_SESSION_KEY),
  );
}

export function putActiveSession(db: AnchorDB, row: ActiveSessionRow): Promise<IDBValidKey> {
  return tx<IDBValidKey>(db, STORE_ACTIVE, 'readwrite', (s) => s.put(row));
}

export function clearActiveSession(db: AnchorDB): Promise<undefined> {
  return tx<undefined>(db, STORE_ACTIVE, 'readwrite', (s) => s.clear());
}
