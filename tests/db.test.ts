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
  DB_VERSION,
  addProject,
  deleteProject,
  addSession,
  addTask,
  clearActiveSession,
  getActiveSession,
  getProjects,
  getSessions,
  getTasks,
  openDB,
  putActiveSession,
  putSession,
  updateProjectNotes,
  updateTaskTitle,
  updateTaskStatus,
  type AnchorDB,
  type SessionRow,
} from '../src/db/schema';

let db: AnchorDB;

beforeEach(async () => {
  db = await openDB();
});

afterEach(async () => {
  db.close();
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
});

describe('v3 projects & tasks stores', () => {
  it('creates a project and a task, and reads them back', async () => {
    const project = await addProject(db, 'Uni work');
    expect(project.id).toBeDefined();
    const task = await addTask(db, { projectsId: project.id!, title: 'essay draft', status: 'open' });
    expect(task.id).toBeDefined();

    const projects = await getProjects(db);
    expect(projects).toHaveLength(1);
    expect(projects[0]?.name).toBe('Uni work');

    const tasks = await getTasks(db);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.projectsId).toBe(project.id);
    expect(tasks[0]?.status).toBe('open');
    expect(tasks[0]?.createdAt).toBeGreaterThan(0);
  });

  it('marks a task done via updateTaskStatus (full-row put)', async () => {
    const project = await addProject(db, 'Home');
    const task = await addTask(db, { projectsId: project.id!, title: 'laundry', status: 'open' });
    await updateTaskStatus(db, task.id!, 'done');
    const tasks = await getTasks(db);
    expect(tasks[0]?.status).toBe('done');
    expect(tasks[0]?.title).toBe('laundry'); // full row preserved, not clobbered
  });

  it('is a no-op for a missing task id', async () => {
    await expect(updateTaskStatus(db, 999, 'done')).resolves.toBeUndefined();
  });

  it('exposes version 5', () => {
    expect(DB_VERSION).toBe(5);
  });
});

describe('v5 project notes', () => {
  it('persists notes on a project (round-trip + clear)', async () => {
    const project = await addProject(db, 'Notes project');
    await updateProjectNotes(db, project.id!, '# Ideas\n- first thing\nplain line');
    const stored = (await getProjects(db))[0];
    expect(stored?.notes).toBe('# Ideas\n- first thing\nplain line');

    await updateProjectNotes(db, project.id!, '');
    expect((await getProjects(db))[0]?.notes).toBe('');
  });

  it('is a no-op for a missing project id', async () => {
    await expect(updateProjectNotes(db, 999, 'notes')).resolves.toBeUndefined();
  });
});

describe('v4 activeSession store', () => {
  it('round-trips the in-flight timer state and clears it', async () => {
    expect(await getActiveSession(db)).toBeUndefined();
    const row = {
      key: 'current',
      taskText: 'write essay',
      steps: [{ text: 'open the doc', estimatedMinutes: 2 }],
      stepIndex: 0,
      endTimestamp: Date.now() + 120_000,
      startedAt: Date.now(),
      source: 'fallback' as const,
      held: false,
      nextStepIndex: 0,
    };
    await putActiveSession(db, row);
    const stored = await getActiveSession(db);
    expect(stored?.taskText).toBe('write essay');
    expect(stored?.endTimestamp).toBe(row.endTimestamp);
    expect(stored?.steps).toEqual(row.steps);

    await clearActiveSession(db);
    expect(await getActiveSession(db)).toBeUndefined();
  });
});

describe('v2 -> v4 migration', () => {
  it('creates project/task/activeSession stores on an existing v2 database with sessions intact', async () => {
    // Build a v2-shaped database: sessions + meta stores, no projects/tasks.
    db.close();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        const v2 = req.result;
        v2.createObjectStore('sessions', { keyPath: 'id', autoIncrement: true });
        v2.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = () => {
        const conn = req.result;
        // Write one legacy session row via v2 connection.
        const tx = conn.transaction('sessions', 'readwrite');
        tx.objectStore('sessions').add({
          startedAt: Date.now(),
          hourOfDay: 9,
          energy: 'medium',
          taskText: 'legacy task',
          stepIndex: 0,
          stepText: 'legacy step',
          outcome: 'done',
        });
        tx.oncomplete = () => {
          conn.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    // Reopen at v4: onupgradeneeded runs the full migration chain.
    const upgraded = await openDB();
    expect(upgraded.version).toBe(5);

    // Legacy data survived.
    const sessions = await getSessions(upgraded);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.taskText).toBe('legacy task');

    // New stores work immediately.
    const project = await addProject(upgraded, 'Post-migration');
    const task = await addTask(upgraded, {
      projectsId: project.id!,
      title: 'new task',
      status: 'open',
    });
    expect((await getTasks(upgraded))[0]?.id).toBe(task.id);
    // v4 store is usable too.
    await putActiveSession(upgraded, {
      key: 'current',
      taskText: 'new task',
      steps: [],
      stepIndex: 0,
      endTimestamp: Date.now() + 60_000,
      startedAt: Date.now(),
      source: 'fallback',
      held: false,
      nextStepIndex: 0,
    });
    expect((await getActiveSession(upgraded))?.taskText).toBe('new task');
    upgraded.close();
  });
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


describe('deleteProject', () => {
  it('removes the project and only its tasks; sessions survive', async () => {
    const keep = await addProject(db, 'Keep me');
    const drop = await addProject(db, 'Delete me');
    await addTask(db, { projectsId: drop.id!, title: 'doomed task', status: 'open' });
    await addTask(db, { projectsId: keep.id!, title: 'survivor task', status: 'open' });
    const session = await addSession(db, rowWithUndefinedId({ taskText: 'doomed task' }));

    await deleteProject(db, drop.id!);

    const projects = await getProjects(db);
    expect(projects.map((p) => p.name)).toEqual(['Keep me']);
    const tasks = await getTasks(db);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.title).toBe('survivor task');
    // History is not deleted with the project.
    const sessions = await getSessions(db);
    expect(sessions.some((r) => r.id === session.id)).toBe(true);
  });

  it('is a no-op for a missing project id', async () => {
    await expect(deleteProject(db, 9999)).resolves.toBeUndefined();
  });
});

describe('updateTaskTitle', () => {
  it('renames a task keeping id, status, and project', async () => {
    const project = await addProject(db, 'Rename test');
    const task = await addTask(db, { projectsId: project.id!, title: 'old title', status: 'open' });
    await updateTaskTitle(db, task.id!, 'new title');
    const tasks = await getTasks(db);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.title).toBe('new title');
    expect(tasks[0]?.id).toBe(task.id);
    expect(tasks[0]?.status).toBe('open');
    expect(tasks[0]?.projectsId).toBe(project.id);
  });

  it('is a no-op for a missing task id', async () => {
    await expect(updateTaskTitle(db, 9999, 'ghost')).resolves.toBeUndefined();
    const tasks = await getTasks(db);
    expect(tasks).toHaveLength(0);
  });
});
