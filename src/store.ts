/**
 * Anchor — local store hook: IndexedDB rows -> live Behavioral Profile.
 * Demo Mode swaps an empty Day-1 dataset for the seeded 14-day history.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addSession,
  addProject,
  addTask,
  clearActiveSession,
  clearDemoSessions,
  deleteProject,
  getActiveSession,
  getMeta,
  getProjects,
  getSessions,
  getTasks,
  openDB,
  putActiveSession,
  putSession,
  setMeta,
  updateProjectNotes,
  updateTaskStatus,
  updateTaskTitle,
} from './db/schema';
import type { AnchorDB, ActiveSessionRow, ProjectRow, SessionRow, TaskRow } from './db/schema';
import { computeBehavioralProfile } from './profile/behavioralProfile';
import { generateDemoHistory } from './demo/seed';

export type DemoState = 'off' | 'day14';

const DEMO_KEY = 'demoState';

export function useAnchorStore() {
  const [db, setDb] = useState<AnchorDB | null>(null);
  const [rows, setRows] = useState<SessionRow[]>([]);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  /** In-flight timer state (v4): null when no task is running or held. */
  const [activeSession, setActiveSession] = useState<ActiveSessionRow | null>(null);
  const [demoState, setDemoState] = useState<DemoState>('off');
  /** True when IndexedDB failed to open — writes would silently drop. */
  const [storageError, setStorageError] = useState(false);
  /** True while a Demo Mode toggle is writing/clearing rows (double-tap guard). */
  const [demoBusy, setDemoBusy] = useState(false);
  const demoBusyRef = useRef(false);

  // Open the DB once. A failed open surfaces as a visible error state
  // instead of silently dropping every later write.
  useEffect(() => {
    let cancelled = false;
    openDB()
      .then((d) => {
        if (!cancelled) setDb(d);
      })
      .catch(() => {
        if (!cancelled) setStorageError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load rows + demo flag whenever the DB changes.
  const refresh = useCallback(
    async (db: AnchorDB | null) => {
      if (!db) return;
      const storedDemo = ((await getMeta(db, DEMO_KEY)) as DemoState | undefined) ?? 'off';
      setDemoState(storedDemo);
      // Seeded demo rows and live rows live in the same store; the profile
      // always computes live from whatever is stored.
      setRows(await getSessions(db));
      setProjects(await getProjects(db));
      setTasks(await getTasks(db));
      setActiveSession((await getActiveSession(db)) ?? null);
    },
    [],
  );

  useEffect(() => {
    void refresh(db);
  }, [db, refresh]);

  const setDemo = useCallback(
    async (next: DemoState) => {
      if (!db || demoBusyRef.current) return;
      demoBusyRef.current = true;
      setDemoBusy(true);
      try {
        // Delete ONLY simulated rows — real user history survives the toggle.
        await clearDemoSessions(db);
        if (next === 'day14') {
          // Seed the simulated history as flagged rows so live taps update
          // metrics and a later toggle removes just these rows again.
          for (const row of generateDemoHistory()) {
            await addSession(db, { ...row, simulated: true });
          }
        }
        await setMeta(db, DEMO_KEY, next);
        await refresh(db);
      } finally {
        demoBusyRef.current = false;
        setDemoBusy(false);
      }
    },
    [db, refresh],
  );

  const addRow = useCallback(
    async (row: SessionRow): Promise<SessionRow> => {
      if (!db) return row;
      // Rows carrying an id (stall-rescue updates) must go through put();
      // add() with a taken id throws ConstraintError.
      const saved =
        row.id === undefined
          ? await addSession(db, row)
          : { ...row, id: await putSession(db, row) };
      await refresh(db);
      return saved;
    },
    [db, refresh],
  );

  const updateRow = useCallback(
    async (row: SessionRow): Promise<void> => {
      if (!db || row.id === undefined) return;
      await putSession(db, row);
      await refresh(db);
    },
    [db, refresh],
  );

  const createProject = useCallback(
    async (name: string): Promise<ProjectRow | null> => {
      if (!db || !name.trim()) return null;
      const project = await addProject(db, name);
      await refresh(db);
      return project;
    },
    [db, refresh],
  );

  const createTask = useCallback(
    async (task: { projectsId: number; title: string; status: 'open' | 'done' }): Promise<TaskRow | null> => {
      if (!db || !task.title.trim()) return null;
      const saved = await addTask(db, task);
      await refresh(db);
      return saved;
    },
    [db, refresh],
  );

  const setTaskDone = useCallback(
    async (taskId: number, done: boolean): Promise<void> => {
      if (!db) return;
      await updateTaskStatus(db, taskId, done ? 'done' : 'open');
      await refresh(db);
    },
    [db, refresh],
  );

  /** Rename a pre-filed task (chip edited before its breakdown started). */
  const renameTask = useCallback(
    async (taskId: number, title: string): Promise<void> => {
      if (!db || !title.trim()) return;
      await updateTaskTitle(db, taskId, title);
      await refresh(db);
    },
    [db, refresh],
  );

  /** Persist freeform notes on a project (v5). */
  const updateNotes = useCallback(
    async (projectId: number, notes: string): Promise<void> => {
      if (!db) return;
      await updateProjectNotes(db, projectId, notes);
      await refresh(db);
    },
    [db, refresh],
  );

  /** Delete a project and its tasks; session history is preserved. */
  const removeProject = useCallback(
    async (projectId: number): Promise<void> => {
      if (!db) return;
      await deleteProject(db, projectId);
      await refresh(db);
    },
    [db, refresh],
  );

  /** Persist the in-flight timer state (called when a step starts or is
   *  held). Wall-clock endTimestamp makes the record resume-accurate. */
  const saveActiveSession = useCallback(
    async (row: ActiveSessionRow): Promise<void> => {
      if (!db) return;
      await putActiveSession(db, row);
      setActiveSession(row);
    },
    [db],
  );

  /** Toggle the held flag (kept running vs put on hold). */
  const setSessionHeld = useCallback(
    async (held: boolean): Promise<void> => {
      if (!db) return;
      const current = await getActiveSession(db);
      if (!current) return;
      const next = { ...current, held };
      await putActiveSession(db, next);
      setActiveSession(next);
    },
    [db],
  );

  /** Clear the active session (step finished, task abandoned, or reset). */
  const clearSession = useCallback(async (): Promise<void> => {
    if (!db) return;
    await clearActiveSession(db);
    setActiveSession(null);
  }, [db]);

  const profile = useMemo(() => computeBehavioralProfile(rows), [rows]);

  return {
    db,
    rows,
    projects,
    tasks,
    activeSession,
    profile,
    demoState,
    demoBusy,
    storageError,
    setDemo,
    addRow,
    updateRow,
    createProject,
    createTask,
    setTaskDone,
    renameTask,
    updateNotes,
    removeProject,
    saveActiveSession,
    setSessionHeld,
    clearSession,
    refresh: () => refresh(db),
  };
}
