import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import type { BehavioralProfile } from '../profile/behavioralProfile';
import type { EnergyLevel, Obstacle, Outcome, ProjectRow, SessionRow, StallReason, TaskRow, ActiveSessionRow } from '../db/schema';
import { streamBreakdown, type GeneratedStep } from '../llm/breakdown';
import { compressImage, extractTasksFromImage, isImageFile, parseTaskList, taskFromFile } from '../llm/image';
import { isSpeechSupported, SpeechInput } from '../voice/speech';
import type { ClassifiedMessage } from '../llm/classify';
import { formatRemaining, remainingMs, useTimestampTimer } from '../timer';
import { TodayStats, WeekStrip, greetingFor } from './common';
import type { DemoState } from '../store';

export type Screen =
  | { name: 'checkin' }
  | { name: 'task' }
  | { name: 'steps'; taskText: string; steps: GeneratedStep[]; source: 'llm' | 'fallback'; nextStepIndex: number }
  | { name: 'timer'; taskText: string; steps: GeneratedStep[]; stepIndex: number; endTimestamp: number; startedAt: number; timerEstimatedMinutes: number; source: 'llm' | 'fallback'; stallSeconds: number; stallReasons: StallReason[]; nextStepIndex?: number }
  | { name: 'outcome'; taskText: string; steps: GeneratedStep[]; stepIndex: number; endTimestamp: number; startedAt: number; timerEstimatedMinutes: number; source: 'llm' | 'fallback'; stallSeconds: number; stallReasons: StallReason[] }
  | { name: 'summary'; taskText: string; totalMinutes: number; stepsDone: number; stepCount: number; rescuedCount: number }
  | { name: 'wrapup' }
  | { name: 'project'; projectId: number }
  | { name: 'dayview'; dayStart: number };

const RESCUE_SECONDS = 120; // the 2-minute micro-action

/** 1C: honest minute display — minutes and seconds when there's a
 *  meaningful remainder ("1m 24s"), so the preview matches the ring. */
function formatMinutes(mins: number): string {
  const totalSeconds = Math.round(mins * 60);
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  if (s === 0) return `${m} min`;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

/** Confirm chip for a classified message: shows the parsed task (and
 *  project assignment), Start, and one-tap edit. */
function ParsedChip({
  task,
  project,
  onConfirm,
  onEdit,
}: {
  task: string;
  project: string | null;
  onConfirm: () => void;
  onEdit: (task: string) => void;
}): JSX.Element {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task);
  return (
    <div className="rounded-2xl bg-cloud p-3">
      {editing ? (
        <div className="flex items-center gap-2">
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="flex-1 rounded-xl bg-mist px-3 py-2 text-sm text-ink outline-none focus:ring-2 focus:ring-teal"
          />
          <button
            type="button"
            onClick={() => {
              setEditing(false);
              if (draft.trim()) onEdit(draft.trim());
            }}
            className="rounded-xl bg-teal px-3 py-2 text-sm font-medium text-cloud"
          >
            Start
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-3">
          {/* min-w-0 + truncate: a long task text or project name must
              never push the Edit/Start buttons out of the chip. */}
          <span className="min-w-0 flex-1 truncate text-sm text-ink">
            Task: <span className="font-medium">“{task}”</span>
            {project && (
              <span className="text-teal">
                {' '}
                → {project}
              </span>
            )}
          </span>
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="text-xs text-coolslate underline-offset-4 hover:underline"
          >
            Edit
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-xl bg-teal px-4 py-1.5 text-sm font-semibold text-cloud"
          >
            Start
          </button>
        </div>
      )}
    </div>
  );
}

export function CheckinScreen({
  onStartTask,
  onOpenProject,
  onPickDay,
  onClassify,
  onAssignProject,
  onCreateProject,
  projects,
  rows,
  tasks,
  demoState,
}: {
  /** Tap an open project task -> jump straight into the step flow. */
  onStartTask: (title: string) => void;
  /** Tap a project card header -> open the project's task list. */
  onOpenProject: (projectId: number) => void;
  /** Tap a day in the week strip -> open the read-only day view. */
  onPickDay: (dayStart: number) => void;
  /** Classify the raw message (LLM with local-heuristic fallback); returns
   *  the parsed result used to render confirm chips. */
  onClassify: (taskText: string) => Promise<ClassifiedMessage>;
  /** File a confirmed task into a project by name (no-op when null). */
  onAssignProject: (taskText: string, project: string | null) => void;
  /** Create a project from the picker (same store path as TaskScreen's). */
  onCreateProject: (name: string) => Promise<ProjectRow | null>;
  projects: ProjectRow[];
  rows: SessionRow[];
  tasks: TaskRow[];
  demoState: DemoState;
}): JSX.Element {
  const [draft, setDraft] = useState('');
  /** Parsed-but-unconfirmed message awaiting the user's go-ahead. */
  const [parsed, setParsed] = useState<ClassifiedMessage | null>(null);
  const [classifying, setClassifying] = useState(false);
  /** Photo flow: busy flag, one-shot error, hidden file inputs. */
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  /** Paperclip menu: closed by default; Escape or outside tap closes it. */
  const [clipMenuOpen, setClipMenuOpen] = useState(false);
  const clipWrapperRef = useRef<HTMLDivElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** Voice flow: live recognition state + one wrapper instance reused
   *  across utterances. Unsupported browsers simply never show the mic. */
  const speechSupported = useMemo(() => isSpeechSupported(), []);
  const speechRef = useRef<SpeechInput | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  /** Manually chosen project (null = auto-detect from the message).
   *  A pick overrides the classifier's project suggestion. */
  const [pickedProjectId, setPickedProjectId] = useState<number | null>(null);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const projectMenuRef = useRef<HTMLDivElement>(null);

  /** The project a confirmed task will be filed into: a manual pick wins
   *  over the classifier's suggestion. */
  const effectiveProject = (classified: string | null): string | null => {
    if (pickedProjectId !== null) {
      return projects.find((p) => p.id === pickedProjectId)?.name ?? classified;
    }
    return classified;
  };

  // Outside tap or Escape closes the attachment menu. The inputs live
  // inside the wrapper, so menu buttons must close it explicitly first.
  useEffect(() => {
    if (!clipMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!clipWrapperRef.current?.contains(e.target as Node)) {
        setClipMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setClipMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [clipMenuOpen]);

  // Same dismissal behavior for the project picker menu.
  useEffect(() => {
    if (!projectMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!projectMenuRef.current?.contains(e.target as Node)) {
        setProjectMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setProjectMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [projectMenuOpen]);

  /** Create a project from the picker and select it immediately. */
  const addProjectFromPicker = async () => {
    const name = newProjectName.trim();
    if (!name) return;
    const created = await onCreateProject(name);
    if (created?.id !== undefined) {
      setPickedProjectId(created.id);
      setNewProjectName('');
      setProjectMenuOpen(false);
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    setClassifying(true);
    setParsed(null);
    const result = await onClassify(text);
    setParsed(result);
    setClassifying(false);
  };

  /** Hold-to-talk: start recognition; live interim text fills the draft. */
  const startVoice = () => {
    if (speechRef.current?.active) return;
    setVoiceError(null);
    const input = speechRef.current ?? new SpeechInput();
    speechRef.current = input;
    // Preserve anything already typed; spoken text appends after it.
    const typedBefore = draft.trim();
    input.start({
      onTranscript: (text) => {
        setDraft(typedBefore ? `${typedBefore} ${text}` : text);
      },
      onEnd: () => {
        setListening(false);
        // Adopt the finalized transcript so the draft doesn't keep the
        // interim (already-replaced) text if events fired out of order.
        const finalText = input.transcript;
        if (finalText.length > 0) {
          setDraft(typedBefore ? `${typedBefore} ${finalText}` : finalText);
        }
      },
      onError: (message) => setVoiceError(message),
    });
    setListening(true);
  };

  const stopVoice = () => {
    speechRef.current?.stop();
  };

  /** One picked file: images go to the vision model; anything else
   *  (PDF, doc, …) becomes a task from its filename. Nothing persists. */
  const handleAttachment = async (file: File) => {
    if (!isImageFile(file)) {
      // Non-image: no upload — the filename alone is the task text.
      const taskText = taskFromFile(file);
      setParsed({ intent: 'single', tasks: [taskText], project: null });
      return;
    }
    setPhotoError(null);
    setParsed(null);
    setPhotoBusy(true);
    try {
      const compressed = await compressImage(file);
      const raw = await extractTasksFromImage(compressed);
      if (raw === null) {
        setPhotoError('Could not read the photo — try again or just type the task.');
        return;
      }
      const tasks = parseTaskList(raw);
      if (tasks.length === 0) {
        setPhotoError('No tasks found in that photo.');
        return;
      }
      // Reuse the chip flow: multi renders one chip per extracted task.
      setParsed({ intent: tasks.length > 1 ? 'multi' : 'single', tasks, project: null });
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Could not process that photo.');
    } finally {
      setPhotoBusy(false);
    }
  };

  /** Confirm a parsed task: file it into the project (manual pick >
   *  classifier suggestion) and start. The pick resets afterwards. */
  const confirmTask = (taskText: string, project: string | null) => {
    setParsed(null);
    setPickedProjectId(null);
    onStartTask(taskText);
    onAssignProject(taskText, project);
  };
  // ALL tasks (open + done) feed the aggregate; only open ones are tappable.
  // "Inbox" is the internal parking lot for project-less tasks — it is not
  // a user-facing project, so it gets no card; its tasks surface here.
  const visibleProjects = projects.filter((p) => p.name !== 'Inbox');
  const projectsWithTasks = visibleProjects
    .map((p) => ({ project: p, tasks: tasks.filter((t) => t.projectsId === p.id) }))
    .filter((g) => g.tasks.length > 0);
  // Open tasks NOT already tappable in a project card below — those chips
  // cover their own tasks, so this section catches the rest (Inbox tasks
  // and any card-less project's tasks). Most recent first, capped so an
  // overdue pile-up never becomes a wall.
  const visibleProjectIds = new Set(visibleProjects.map((p) => p.id));
  const unfinishedTasks = tasks
    .filter(
      (t) =>
        t.status === 'open' &&
        (t.projectsId === null || !visibleProjectIds.has(t.projectsId)),
    )
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 5);
  const canSend = draft.trim().length > 0;
  return (
    <div className="px-4 py-6">
      {/* Wireframe-inspired greeting header: friendly, no login needed. */}
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-cloud text-lg">
          ⚓
        </div>
        <div>
          <div className="text-xl font-semibold">{greetingFor(new Date().getHours())}</div>
          <div className="text-xs text-coolslate">
            {demoState === 'day14' ? 'simulating a 14-day history' : 'one thing at a time'}
          </div>
        </div>
      </div>
      <WeekStrip rows={rows} onPickDay={onPickDay} />
      {/* Unfinished tasks: open tasks not already shown inside a project
          card below, most recent first. One tap jumps straight into the
          task's breakdown. */}
      {unfinishedTasks.length > 0 && (
        <>
          <h2 className="mt-8 text-lg font-semibold">Unfinished tasks</h2>
          <div className="mt-3 space-y-2">
            {unfinishedTasks.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => onStartTask(t.title)}
                className="flex w-full items-center justify-between rounded-2xl bg-cloud px-4 py-3 text-left hover:bg-ice"
              >
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                  {t.title}
                </span>
                <span className="ml-3 shrink-0 text-xs text-teal">Continue →</span>
              </button>
            ))}
          </div>
        </>
      )}
      {projectsWithTasks.length > 0 && (
        <>
          <h2 className="mt-8 text-lg font-semibold">Your projects</h2>
          <div className="mt-3 space-y-3">
            {projectsWithTasks.map(({ project, tasks: groupTasks }) => {
              // Aggregate progress: sessions whose taskText matches any
              // task title in this group. Sessions predate the tasks store
              // (v2 data), so title matching is the join — and the only
              // stable identifier carried through the step flow.
              const titles = new Set(groupTasks.map((t) => t.title));
              const groupSessions = rows.filter(
                (r) => titles.has(r.taskText) && !r.simulated,
              );
              const focusedMinutes = groupSessions.reduce(
                (sum, r) => sum + (r.actualMinutes ?? 0),
                0,
              );
              const completedSteps = groupSessions.filter(
                (r) => r.outcome === 'done' || r.outcome === 'partly_done',
              ).length;
              const openCount = groupTasks.filter((t) => t.status === 'open').length;
              const doneCount = groupTasks.length - openCount;
              return (
                <div key={project.id} className="rounded-2xl bg-cloud p-4">
                  <button
                    type="button"
                    onClick={() => project.id !== undefined && onOpenProject(project.id)}
                    className="flex w-full items-baseline justify-between text-left"
                  >
                    <span className="font-semibold text-ink">{project.name}</span>
                    <span className="text-xs text-teal">{openCount} open</span>
                  </button>
                  {/* Aggregate progress from real session rows. */}
                  <div className="mt-1 flex gap-4 text-xs text-coolslate">
                    <span>{focusedMinutes} min focused</span>
                    <span>{completedSteps} steps done</span>
                    {doneCount > 0 && <span>{doneCount} task{doneCount === 1 ? '' : 's'} finished</span>}
                  </div>
                  <div className="mt-2 space-y-1">
                    {groupTasks
                      .filter((t) => t.status === 'open')
                      .map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => onStartTask(t.title)}
                          className="w-full rounded-xl bg-mist px-3 py-2 text-left text-sm text-ink active:bg-ice"
                        >
                          {t.title}
                        </button>
                      ))}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
      {/* Chat-style entry: the message IS the task. Send classifies it
          first; the parsed result shows as confirm chip(s) with one-tap
          edit before the breakdown starts. */}
      {classifying && (
        <p className="mt-6 animate-pulse text-sm text-coolslate">Reading your message…</p>
      )}
      {parsed && (
        <div className="mt-6 space-y-2">
          {parsed.intent === 'single' ? (
            <ParsedChip
              task={parsed.tasks[0] ?? ''}
              project={effectiveProject(parsed.project)}
              onConfirm={() => confirmTask(parsed.tasks[0] ?? '', effectiveProject(parsed.project))}
              onEdit={(task) => confirmTask(task, effectiveProject(parsed.project))}
            />
          ) : (
            <>
              <p className="text-xs uppercase tracking-wide text-coolslate">
                Look like a few tasks — start one:
              </p>
              {parsed.tasks.map((t) => (
                <ParsedChip
                  key={t}
                  task={t}
                  project={effectiveProject(parsed.project)}
                  onConfirm={() => confirmTask(t, effectiveProject(parsed.project))}
                  onEdit={(task) => confirmTask(task, effectiveProject(parsed.project))}
                />
              ))}
            </>
          )}
          <button
            type="button"
            onClick={() => setParsed(null)}
            className="text-sm text-coolslate underline-offset-4 hover:underline"
          >
            Discard
          </button>
        </div>
      )}
      <form
        className="mt-8"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSend) void send();
        }}
      >
        <div className="flex items-end gap-2 rounded-2xl bg-cloud p-2">
          {/* Paperclip menu: photos (camera/gallery on mobile) or any
              file (system file explorer). The image is compressed
              client-side and never persisted; other files only donate
              their filename as task text. */}
          <div ref={clipWrapperRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setClipMenuOpen((open) => !open)}
              disabled={photoBusy}
              aria-label="Attach a photo or file"
              aria-expanded={clipMenuOpen}
              aria-haspopup="menu"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-lg text-coolslate hover:text-ink disabled:opacity-30"
            >
              {photoBusy ? '…' : '📎'}
            </button>
            {clipMenuOpen && (
              <div
                role="menu"
                aria-label="Attachment options"
                className="absolute bottom-12 left-0 z-10 w-52 overflow-hidden rounded-xl border border-mist bg-white shadow-lg"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setClipMenuOpen(false);
                    photoInputRef.current?.click();
                  }}
                  className="block w-full px-4 py-3 text-left text-sm text-ink hover:bg-cloud"
                >
                  📷 Photo
                  <span className="block text-xs text-coolslate">
                    camera or gallery
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setClipMenuOpen(false);
                    fileInputRef.current?.click();
                  }}
                  className="block w-full border-t border-mist px-4 py-3 text-left text-sm text-ink hover:bg-cloud"
                >
                  📄 Any file
                  <span className="block text-xs text-coolslate">
                    PDFs, docs — filename becomes the task
                  </span>
                </button>
              </div>
            )}
          </div>
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Reset so picking the same file twice re-fires change.
              e.target.value = '';
              if (file) void handleAttachment(file);
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void handleAttachment(file);
            }}
          />
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends (Shift+Enter = newline) — chat convention.
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (canSend) void send();
              }
            }}
            rows={2}
            placeholder={listening ? 'Listening… speak now' : 'What needs doing?'}
            aria-label="New task message"
            className="max-h-32 flex-1 resize-none bg-transparent px-2 py-2 text-base text-ink outline-none placeholder:text-coolslate"
          />
          {/* Project picker: optional override for the classifier's
              project suggestion. A picked project files the confirmed
              task into it; "Auto" leaves detection to the message.
              The pill caps at ~14 chars ("mobile develop…") so the
              chat textarea keeps its width on narrow screens. */}
          <div ref={projectMenuRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setProjectMenuOpen((open) => !open)}
              aria-label="Choose a project for this task"
              aria-expanded={projectMenuOpen}
              aria-haspopup="menu"
              className={`flex h-10 max-w-24 items-center gap-1 rounded-xl px-3 text-sm ${
                pickedProjectId !== null
                  ? 'bg-teal/10 text-teal'
                  : 'text-coolslate hover:text-ink'
              }`}
            >
              <span aria-hidden>📁</span>
              <span className="truncate">
                {pickedProjectId !== null
                  ? projects.find((p) => p.id === pickedProjectId)?.name ?? 'project'
                  : 'Auto'}
              </span>
            </button>
            {projectMenuOpen && (
              <div
                role="menu"
                aria-label="Project options"
                className="absolute bottom-12 right-0 z-10 w-56 overflow-hidden rounded-xl border border-mist bg-white shadow-lg"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setPickedProjectId(null);
                    setProjectMenuOpen(false);
                  }}
                  className="block w-full px-4 py-2.5 text-left text-sm text-ink hover:bg-cloud"
                >
                  Auto
                  <span className="block text-xs text-coolslate">
                    detect from the message
                  </span>
                </button>
                {projects
                  .filter((p) => p.name !== 'Inbox')
                  .map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setPickedProjectId(p.id ?? null);
                      setProjectMenuOpen(false);
                    }}
                    className="block w-full border-t border-mist px-4 py-2.5 text-left text-sm text-ink hover:bg-cloud"
                  >
                    <span className="block truncate">{p.name}</span>
                  </button>
                ))}
                <div className="border-t border-mist p-2">
                  <input
                    value={newProjectName}
                    onChange={(e) => setNewProjectName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void addProjectFromPicker();
                      }
                    }}
                    placeholder="New project…"
                    aria-label="New project name"
                    className="w-full rounded-lg bg-cloud px-3 py-2 text-sm text-ink outline-none placeholder:text-coolslate focus:ring-2 focus:ring-teal"
                  />
                </div>
              </div>
            )}
          </div>
          {/* Mic: hold-to-talk via Web Speech API; live interim results
              fill the textarea. Hidden entirely on unsupported browsers. */}
          {speechSupported && (
            <button
              type="button"
              aria-label={listening ? 'Stop voice input' : 'Speak your task'}
              aria-pressed={listening}
              onClick={() => (listening ? stopVoice() : startVoice())}
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-lg ${
                listening
                  ? 'animate-pulse bg-ink text-cloud'
                  : 'text-coolslate hover:text-ink'
              }`}
            >
              🎙
            </button>
          )}
          <button
            type="submit"
            disabled={!canSend}
            aria-label="Send"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal text-lg text-cloud disabled:opacity-30"
          >
            ↑
          </button>
        </div>
        {photoError && (
          <p className="mt-2 text-sm text-coral">{photoError}</p>
        )}
        {voiceError && (
          <p className="mt-2 text-sm text-coral">{voiceError}</p>
        )}
      </form>
      <TodayStats rows={rows} />
    </div>
  );
}

export function TaskScreen({
  onSubmit,
  streaming,
  draft,
  onDraftChange,
  projects,
  onCreateProject,
  selectedProjectId,
  onSelectProject,
}: {
  onSubmit: (taskText: string) => void;
  streaming: boolean;
  draft: string;
  onDraftChange: (v: string) => void;
  /** Existing projects for the optional add-to-project picker. */
  projects: ProjectRow[];
  onCreateProject: (name: string) => Promise<ProjectRow | null>;
  /** Currently chosen project (null = none). */
  selectedProjectId: number | null;
  onSelectProject: (id: number | null) => void;
}): JSX.Element {
  const [newProjectName, setNewProjectName] = useState('');
  const [addingProject, setAddingProject] = useState(false);

  const addProject = async () => {
    const created = await onCreateProject(newProjectName);
    if (created?.id !== undefined) {
      onSelectProject(created.id);
      setNewProjectName('');
      setAddingProject(false);
    }
  };

  return (
    <div className="px-4 py-10">
      <h1 className="text-xl font-semibold">What's the one task?</h1>
      <p className="mt-1 text-sm text-coolslate">
        Just one. We'll break it into steps.
      </p>
      <form
        className="mt-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) onSubmit(draft.trim());
        }}
      >
        <input
          autoFocus
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          placeholder="e.g. do my assignment"
          className="w-full rounded-2xl bg-cloud px-4 py-4 text-lg outline-none placeholder:text-coolslate focus:ring-2 focus:ring-teal"
        />
        {/* Optional project grouping — hidden complexity by default: only
            expanded if the user opts in. */}
        <div className="mt-4">
          {!addingProject ? (
            <div className="flex items-center gap-2">
              <select
                value={selectedProjectId ?? ''}
                onChange={(e) => onSelectProject(e.target.value === '' ? null : Number(e.target.value))}
                className="flex-1 rounded-xl bg-cloud px-3 py-2 text-sm text-ink outline-none"
                aria-label="Add to project"
              >
                <option value="">No project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setAddingProject(true)}
                className="rounded-xl bg-cloud px-3 py-2 text-sm text-teal"
              >
                + New project
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <input
                autoFocus
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder="Project name"
                className="flex-1 rounded-xl bg-cloud px-3 py-2 text-sm outline-none placeholder:text-coolslate focus:ring-2 focus:ring-teal"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (newProjectName.trim()) void addProject();
                  }
                }}
              />
              <button
                type="button"
                onClick={() => newProjectName.trim() && void addProject()}
                disabled={!newProjectName.trim()}
                className="rounded-xl bg-teal px-3 py-2 text-sm font-medium text-cloud disabled:opacity-40"
              >
                Add
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddingProject(false);
                  setNewProjectName('');
                }}
                className="rounded-xl bg-cloud px-3 py-2 text-sm text-coolslate"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
        <button
          type="submit"
          disabled={streaming || !draft.trim()}
          className="mt-4 w-full rounded-2xl bg-teal px-5 py-4 text-lg font-semibold text-cloud disabled:opacity-40"
        >
          {streaming ? 'Breaking it down…' : draft.trim() ? 'Break it down' : 'Type a task first'}
        </button>
      </form>
    </div>
  );
}

export function StepsScreen({
  screen,
  profile,
  onAdaptedPill,
  onStart,
}: {
  screen: Extract<Screen, { name: 'steps' }>;
  profile: BehavioralProfile;
  onAdaptedPill?: boolean;
  onStart: (stepIndex: number) => void;
}): JSX.Element {
  const first = screen.steps[0];
  const next = screen.steps[screen.nextStepIndex] ?? screen.steps[0];
  // 1.10: enforce the learned stall threshold — show the finished prefix
  // (for the rail) plus at most N upcoming steps.
  const upcomingCount = Math.max(1, Math.min(profile.stallThreshold, 6));
  const visibleSteps = screen.steps.slice(
    0,
    Math.min(screen.steps.length, screen.nextStepIndex + upcomingCount),
  );
  const rawMinutes = next?.estimatedMinutes;
  // 2.2: show the adapted estimate, e.g. "5 min -> 7 min, 1.45x".
  const paddedMinutes =
    rawMinutes !== undefined
      ? Math.max(0.5, rawMinutes * profile.timeEstimationMultiplier)
      : undefined;
  return (
    <div className="px-4 py-10">
      <h1 className="text-xl font-semibold">
        {screen.nextStepIndex === 0 ? "Here's your first step" : 'Keep going'}
      </h1>
      <p className="mt-1 text-sm text-coolslate">
        {next
          ? rawMinutes !== undefined && Math.round(paddedMinutes!) !== rawMinutes
            ? `${formatMinutes(rawMinutes)} → ${formatMinutes(paddedMinutes!)} · ${profile.timeEstimationMultiplier}x from your history`
            : `${rawMinutes} min · one thing at a time`
          : '…'}
      </p>
      {/* 2.2 win 5: repeat the task so the steps have context; matters most
          when fallback steps are generic ("Gather the one thing…"). */}
      <p className="mt-3 text-xs text-coolslate">For: {screen.taskText}</p>
      {visibleSteps.length === 0 && (
        <p className="mt-6 animate-pulse text-coolslate">Streaming your steps…</p>
      )}
      {/* Wireframe-inspired checklist rail: steps connected by a vertical
          line; completed steps get a checkmark, the next step is the
          highlighted card. Glanceable "where am I" for ADHD working memory. */}
      {visibleSteps.map((step, i) => {
        const done = i < screen.nextStepIndex;
        const isNext = i === screen.nextStepIndex;
        return (
          <div key={`${i}-${step.text}`} className="relative mt-4 pl-11">
            {/* rail segment above each item */}
            <div
              className={`absolute left-[14px] top-[-16px] w-0.5 rounded ${
                i === 0 ? 'bg-transparent' : done ? 'bg-teal' : 'bg-ice'
              } h-4`}
            />
            {/* check circle */}
            <div
              className={`absolute left-0 top-0 flex h-7 w-7 items-center justify-center rounded-full border-2 text-sm ${
                done
                  ? 'border-teal bg-teal text-cloud'
                  : isNext
                    ? 'border-teal text-cloud'
                    : 'border-ice text-coolslate'
              }`}
            >
              {done ? '✓' : i + 1}
            </div>
            <button
              type="button"
              onClick={() => !done && onStart(i)}
              disabled={done}
              className={`w-full rounded-2xl px-5 py-4 text-left ${
                isNext
                  ? 'bg-teal text-cloud'
                  : 'bg-cloud text-ink font-medium opacity-80'
              } disabled:opacity-50`}
            >
              <span className={`text-lg ${isNext ? 'font-semibold' : 'font-medium'}`}>
                {step.text}
              </span>
              <div className="text-sm font-normal text-coolslate">
                {isNext
                  ? 'Tap to start the timer'
                  : done
                    ? 'Finished'
                    : `Step ${i + 1} · ${step.estimatedMinutes} min`}
              </div>
            </button>
          </div>
        );
      })}
      {visibleSteps.length > 0 && screen.steps.length > visibleSteps.length && (
        <p className="mt-3 text-xs text-coolslate">
          +{screen.steps.length - visibleSteps.length} more steps after these — shown one at a time.
        </p>
      )}
      {screen.source === 'fallback' && visibleSteps.length > 0 && (
        <p className="mt-3 text-xs text-amber-soft">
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
  onLogRough,
}: {
  screen: Extract<Screen, { name: 'timer' }>;
  onStuck: (reason: StallReason) => void;
  stallSeconds: number;
  stallReasons: StallReason[];
  onFinish: () => void;
  onLogRough: () => void;
}): JSX.Element {
  const { remainingMs: remaining } = useTimestampTimer(screen.endTimestamp);
  const step = screen.steps[screen.stepIndex];
  // 2.2 win 4: a real, obvious button (details/summary's disclosure triangle
  // reads as a settings widget, not a call for help).
  const [showStuck, setShowStuck] = useState(false);
  const totalMs = Math.max(1, screen.endTimestamp - screen.startedAt);
  // 2.2 win 3: ring fraction shrinks as time disappears — a glance conveys
  // remaining time for time-blind users; digits alone don't.
  const fraction = Math.max(0, Math.min(1, remaining / totalMs));
  const C = 2 * Math.PI * 88; // ring radius in SVG units
  return (
    <div className="px-4 py-10">
      <div className="text-center">
        <div className="text-xs uppercase tracking-wide text-coolslate">
          Step {screen.stepIndex + 1} of {screen.steps.length}
        </div>
        <div className="relative mx-auto mt-4 flex h-56 w-56 items-center justify-center">
          <svg viewBox="0 0 200 200" className="absolute inset-0 -rotate-90">
            <circle cx="100" cy="100" r="88" fill="none" stroke="#dce3ea" strokeWidth="8" />
            <circle
              cx="100"
              cy="100"
              r="88"
              fill="none"
              stroke={fraction > 0.25 ? '#2b7a9b' : '#e0a44c'}
              strokeWidth="8"
              strokeLinecap="round"
              strokeDasharray={C}
              strokeDashoffset={C * (1 - fraction)}
            />
          </svg>
          <div className="text-5xl font-bold tabular-nums">{formatRemaining(remaining)}</div>
        </div>
        <div className="mx-auto mt-4 max-w-sm text-coolslate">{step?.text}</div>
      </div>

      <div className="mt-10 space-y-3">
        <button
          type="button"
          onClick={onFinish}
          className="w-full rounded-2xl bg-teal px-5 py-4 text-lg font-semibold"
        >
          I'm done with this step
        </button>
        {/* 1A: the rough-path link is small and unobtrusive — reflection is
            opt-in, never a toll booth between steps. */}
        <button
          type="button"
          onClick={onLogRough}
          className="w-full text-sm text-coolslate underline-offset-4 hover:underline"
        >
          Wait — it felt rough
        </button>
        <button
          type="button"
          onClick={() => setShowStuck((v) => !v)}
          className="w-full rounded-2xl bg-cloud px-5 py-4 text-lg font-medium text-amber-soft"
        >
          I'm stuck{stallSeconds > 0 ? ` (${Math.round(stallSeconds / 60)} min stalled)` : ''}
        </button>
        {showStuck && (
          <div className="rounded-2xl bg-cloud px-5 py-4">
            <p className="text-sm text-coolslate">One tap — why?</p>
            <div className="mt-3 space-y-2">
              {(['too_big', 'distracted', 'unclear'] as StallReason[]).map((reason) => (
                <button
                  key={reason}
                  type="button"
                  onClick={() => onStuck(reason)}
                  className="w-full rounded-xl bg-ice px-4 py-3 text-left text-ink"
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
              <p className="mt-2 text-xs text-coolslate">
                Rescue shrinks this step to a 2-minute micro-action.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const OBSTACLE_WORDS: Record<Exclude<Obstacle, 'other'>, string> = {
  too_big: 'too big',
  distracted: 'distracted',
  unclear: 'unclear',
  tired: 'tired',
  interrupted: 'interrupted',
  no_time: 'short on time',
};

/** Outcomes offered during reflection. 1A: 'done' is excluded — this screen
 *  only opens via the rough link, stuck, or timeout, i.e. the user has
 *  already signalled the step went sideways. */
const REFLECTION_OUTCOMES: Outcome[] = ['partly_done', 'skipped'];

export function OutcomeScreen({
  screen,
  onLog,
}: {
  screen: Extract<Screen, { name: 'outcome' }>;
  onLog: (outcome: Outcome, obstacle?: Obstacle, felt?: EnergyLevel) => void;
}): JSX.Element {
  // 1.7: the obstacle is chosen AFTER the outcome, in a single fill-in-the-
  // blank sentence ("I got ___") — one decision, not a 6-way grid.
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [obstacle, setObstacle] = useState<Obstacle | null>(null);

  if (outcome === null) {
    return (
      <div className="px-4 py-10">
        <h1 className="text-xl font-semibold">What got in the way?</h1>
        <p className="mt-1 text-sm text-coolslate">One tap — that's the whole diary.</p>
        <div className="mt-6 space-y-3">
          {REFLECTION_OUTCOMES.map((o) => (
            <button
              key={o}
              type="button"
              onClick={() => setOutcome(o)}
              className="w-full rounded-2xl bg-cloud px-5 py-4 text-lg font-medium active:bg-ice"
            >
              {o === 'partly_done' ? 'Partly done' : 'Skipped it'}
            </button>
          ))}
          {/* It actually finished after all — close the loop kindly. */}
          <button
            type="button"
            onClick={() => onLog('done')}
            className="w-full rounded-2xl bg-teal px-5 py-4 text-lg font-medium text-cloud"
          >
            Actually, I finished it
          </button>
        </div>
      </div>
    );
  }

  // Fill-in-the-blank: one sentence, one blank, one tap. Options never
  // parade in front of someone mid-paralysis.
  const doneFlow = outcome === 'done' && obstacle === null;
  return (
    <div className="px-4 py-10">
      <h1 className="text-xl font-semibold">What made it tough?</h1>
      <p className="mt-4 text-lg leading-relaxed text-ink">
        {outcome === 'done' && 'I finished, but honestly it felt '}
        {outcome === 'partly_done' && 'I stopped partly because it felt '}
        {outcome === 'skipped' && 'I skipped it because it felt '}
        <span
          className={`font-semibold ${
            obstacle ? 'rounded bg-coral/90 px-1.5 text-cloud' : 'text-coolslate'
          }`}
        >
          {obstacle && obstacle !== 'other' ? OBSTACLE_WORDS[obstacle] : '____'}
        </span>
        .
      </p>
      <div className="mt-6 flex flex-wrap gap-2">
        {(Object.keys(OBSTACLE_WORDS) as Exclude<Obstacle, 'other'>[])
          .filter((ob) => (outcome === 'skipped' ? ob !== 'no_time' : true))
          .map((ob) => (
            <button
              key={ob}
              type="button"
              onClick={() => {
                setObstacle(ob);
                onLog(outcome, ob);
              }}
              className={`rounded-xl px-3 py-2 text-sm ${
                obstacle === ob
                  ? 'bg-coral text-cloud'
                  : 'bg-cloud text-coolslate active:bg-ice'
              }`}
            >
              {OBSTACLE_WORDS[ob]}
            </button>
          ))}
      </div>
      {/* Optional low-friction felt tag — replaces the retired energy
          check-in so the low-energy blocker stat keeps its signal. */}
      <p className="mt-6 text-xs uppercase tracking-wide text-coolslate">How did that feel?</p>
      <div className="mt-2 flex gap-2">
        {(['low', 'medium', 'high'] as EnergyLevel[]).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => onLog(outcome, obstacle ?? undefined, f)}
            className="flex-1 rounded-xl bg-cloud px-3 py-2 text-sm text-coolslate active:bg-ice"
          >
            {f === 'low' ? 'Draining' : f === 'medium' ? 'Okay' : 'Energizing'}
          </button>
        ))}
      </div>
      {doneFlow && (
        <button
          type="button"
          onClick={() => onLog(outcome)}
          className="mt-6 w-full rounded-2xl bg-teal px-5 py-4 text-lg font-semibold"
        >
          It went fine — next step
        </button>
      )}
    </div>
  );
}

export function SummaryScreen({
  screen,
  onStartNew,
  onWrapUp,
  onTaskDone,
}: {
  screen: Extract<Screen, { name: 'summary' }>;
  onStartNew: () => void;
  onWrapUp: () => void;
  /** Fires once when the summary mounts: mark the matching project task done. */
  onTaskDone?: () => void;
}): JSX.Element {
  useEffect(() => {
    onTaskDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Rescued steps are wins, not asterisks — "3 of 3 (1 rescued)" frames the
  // rescue as what got them over the line, never as a demerit.
  return (
    <div className="px-4 py-10">
      <h1 className="text-xl font-semibold">That's the task done</h1>
      <p className="mt-1 text-sm text-coolslate">
        You worked on <span className="text-ink">{screen.taskText}</span> — here's what that took.
      </p>
      <div className="mt-6 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-cloud px-2 py-3">
          <div className="text-2xl font-semibold tabular-nums text-ink">{screen.totalMinutes}</div>
          <div className="text-xs text-coolslate">minutes spent</div>
        </div>
        <div className="rounded-xl bg-cloud px-2 py-3">
          <div className="text-2xl font-semibold tabular-nums text-ink">
            {screen.stepsDone}
            <span className="text-base text-coolslate">/{screen.stepCount}</span>
          </div>
          <div className="text-xs text-coolslate">steps done</div>
        </div>
        <div className="rounded-xl bg-cloud px-2 py-3">
          <div className="text-2xl font-semibold tabular-nums text-ink">{screen.rescuedCount}</div>
          <div className="text-xs text-coolslate">
            {screen.rescuedCount === 1 ? 'rescue counted' : 'rescues counted'}
          </div>
        </div>
      </div>
      {screen.rescuedCount > 0 && (
        <p className="mt-3 text-sm text-teal">
          A stuck moment became a finish — that's the rescue doing its job.
        </p>
      )}
      <div className="mt-8 space-y-3">
        <button
          type="button"
          onClick={onStartNew}
          className="w-full rounded-2xl bg-teal px-5 py-4 text-lg font-semibold text-cloud"
        >
          Start something else
        </button>
        <button
          type="button"
          onClick={onWrapUp}
          className="w-full rounded-2xl bg-cloud px-5 py-4 text-lg font-medium text-ink"
        >
          I'm done for now
        </button>
      </div>
    </div>
  );
}

export function WrapupScreen({ onComeBack }: { onComeBack: () => void }): JSX.Element {
  // Calm end state: no questions, no check-in, no streak guilt. The app
  // simply waits until the user is ready to start again.
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-4 py-10 text-center">
      <div className="text-4xl">⚓</div>
      <h1 className="mt-4 text-xl font-semibold">Good work.</h1>
      <p className="mt-2 max-w-xs text-sm leading-relaxed text-coolslate">
        Anchor is holding your place. Whenever you're ready, one tap starts the next thing.
      </p>
      <button
        type="button"
        onClick={onComeBack}
        className="mt-8 rounded-2xl bg-teal px-8 py-4 text-lg font-semibold text-cloud"
      >
        Start something
      </button>
    </div>
  );
}

/** Dialog shown when leaving an active timer for home: does the timer keep
 *  counting (hyperfocus-friendly) or pause intent until resumed? */
export function ActiveTaskDialog({
  taskText,
  remainingMs,
  onKeepRunning,
  onHold,
  onCancel,
}: {
  taskText: string;
  remainingMs: number;
  onKeepRunning: () => void;
  onHold: () => void;
  onCancel: () => void;
}): JSX.Element {
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-ink/40 p-4 sm:items-center">
      <div className="w-full max-w-sm rounded-2xl bg-cloud p-5">
        <h2 className="text-lg font-semibold text-ink">A timer is running</h2>
        <p className="mt-1 text-sm text-coolslate">
          {formatRemaining(remainingMs)} left on “{taskText}”. Keep it going while you browse, or
          put it on hold?
        </p>
        <div className="mt-4 space-y-2">
          <button
            type="button"
            onClick={onKeepRunning}
            className="w-full rounded-xl bg-teal px-4 py-3 text-base font-semibold text-cloud"
          >
            Keep the task running
          </button>
          <button
            type="button"
            onClick={onHold}
            className="w-full rounded-xl bg-mist px-4 py-3 text-base font-medium text-ink active:bg-ice"
          >
            Put it on hold
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="w-full py-1 text-sm text-coolslate underline-offset-4 hover:underline"
          >
            Stay on this step
          </button>
        </div>
      </div>
    </div>
  );
}

/** Slim banner on the home screen while a task runs or is held. */
export function ActiveSessionBanner({
  taskText,
  endTimestamp,
  held,
  onResume,
  onAbandon,
}: {
  taskText: string;
  endTimestamp: number;
  held: boolean;
  onResume: () => void;
  onAbandon: () => void;
}): JSX.Element {
  const { remainingMs } = useTimestampTimer(held ? null : endTimestamp);
  return (
    <div className="mt-4 flex items-center gap-3 rounded-2xl bg-teal/10 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-ink">{taskText}</div>
        <div className="text-xs text-teal">
          {held
            ? 'On hold'
            : remainingMs > 0
              ? `${formatRemaining(remainingMs)} left`
              : 'Time is up — wrap it up when ready'}
        </div>
      </div>
      <button
        type="button"
        onClick={onResume}
        className="rounded-xl bg-teal px-4 py-2 text-sm font-semibold text-cloud"
      >
        Resume
      </button>
      <button
        type="button"
        onClick={onAbandon}
        aria-label="Abandon task"
        className="rounded-xl px-2 py-2 text-sm text-coolslate hover:text-coral"
      >
        ✕
      </button>
    </div>
  );
}

export function ProjectScreen({
  screen,
  project,
  tasks,
  rows,
  onStartTask,
  onBack,
  onNotesChange,
  onPromoteNote,
  onDeleteProject,
}: {
  screen: Extract<Screen, { name: 'project' }>;
  project: ProjectRow | undefined;
  tasks: TaskRow[];
  rows: SessionRow[];
  onStartTask: (title: string) => void;
  onBack: () => void;
  /** Persist notes (debounced by caller). */
  onNotesChange: (notes: string) => void;
  /** Promote a note line to an open task in this project. */
  onPromoteNote: (title: string) => void;
  /** Delete the project and its tasks (after in-UI confirmation).
   *  The caller navigates home; session history is preserved. */
  onDeleteProject: (projectId: number) => void;
}): JSX.Element {
  const [editingNotes, setEditingNotes] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  /** Delete confirmation: the button is destructive, so it asks first. */
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const groupTasks = tasks
    .filter((t) => t.projectsId === screen.projectId)
    .sort((a, b) => b.createdAt - a.createdAt);
  // Per-task progress from matching session rows (title join).
  const minutesFor = (title: string) =>
    rows.filter((r) => r.taskText === title && !r.simulated).reduce(
      (sum, r) => sum + (r.actualMinutes ?? 0),
      0,
    );
  const totalMinutes = groupTasks.reduce((sum, t) => sum + minutesFor(t.title), 0);
  const doneCount = groupTasks.filter((t) => t.status === 'done').length;
  const notes = project?.notes ?? '';
  // Checklist items: `- ` lines in the notes that are NOT already open tasks.
  const existingTitles = new Set(groupTasks.map((t) => t.title));
  const checklistItems = notes
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- '))
    .map((l) => l.slice(2).trim())
    .filter(Boolean);

  const startEdit = () => {
    setNotesDraft(notes);
    setEditingNotes(true);
  };
  const saveNotes = () => {
    onNotesChange(notesDraft);
    setEditingNotes(false);
  };

  return (
    <div className="px-4 py-6">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-2 text-sm text-coolslate"
      >
        ← Home
      </button>
      <h1 className="mt-3 text-xl font-semibold">{project?.name ?? 'Project'}</h1>
      <p className="mt-1 text-sm text-coolslate">
        {groupTasks.length} task{groupTasks.length === 1 ? '' : 's'} · {doneCount} done ·{' '}
        {totalMinutes} min focused
      </p>

      {/* Delete: destructive, so a two-step inline confirm replaces the
          button row. Sessions (history) are NOT deleted. */}
      <div className="mt-3">
        {!confirmingDelete ? (
          <button
            type="button"
            onClick={() => setConfirmingDelete(true)}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-coral bg-coral/5 px-4 py-2.5 text-sm font-medium text-coral hover:bg-coral/10"
          >
            <span aria-hidden>🗑</span> Delete project
          </button>
        ) : (
          <div className="rounded-xl border border-coral/30 bg-coral/5 p-3">
            <p className="text-sm text-ink">
              Delete “{project?.name}” and its {groupTasks.length} task
              {groupTasks.length === 1 ? '' : 's'}? Your focused-time history stays.
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  if (project?.id !== undefined) onDeleteProject(project.id);
                }}
                className="rounded-xl bg-coral px-4 py-1.5 text-sm font-semibold text-cloud"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                className="rounded-xl bg-mist px-4 py-1.5 text-sm text-coolslate"
              >
                Keep it
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Notes: plain textarea, minimal markdown rendered when saved.
          Line breaks kept, `#` lines bold, `- ` lines become checklist. */}
      <div className="mt-4 rounded-2xl bg-cloud p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink">Notes</h2>
          {!editingNotes && (
            <button
              type="button"
              onClick={startEdit}
              className="text-xs text-teal"
            >
              {notes ? 'Edit' : 'Add notes'}
            </button>
          )}
        </div>
        {editingNotes ? (
          <>
            <textarea
              autoFocus
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
              rows={6}
              placeholder={'Freeform notes.\n# headings render bold\n- lines become a checklist'}
              className="mt-2 w-full resize-y rounded-xl bg-mist px-3 py-2 text-sm text-ink outline-none placeholder:text-coolslate focus:ring-2 focus:ring-teal"
            />
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={saveNotes}
                className="rounded-xl bg-teal px-4 py-2 text-sm font-medium text-cloud"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setEditingNotes(false)}
                className="rounded-xl bg-mist px-4 py-2 text-sm text-coolslate"
              >
                Cancel
              </button>
            </div>
          </>
        ) : notes ? (
          <div className="mt-2 space-y-1">
            {notes.split('\n').map((line, i) => {
              const trimmed = line.trim();
              if (trimmed.startsWith('# ')) {
                return (
                  <p key={i} className="pt-1 text-sm font-semibold text-ink">
                    {trimmed.slice(2)}
                  </p>
                );
              }
              if (trimmed.startsWith('- ')) {
                return (
                  <p key={i} className="text-sm text-coolslate">
                    • {trimmed.slice(2)}
                  </p>
                );
              }
              return trimmed ? (
                <p key={i} className="text-sm leading-relaxed text-coolslate">
                  {line}
                </p>
              ) : null;
            })}
          </div>
        ) : (
          <p className="mt-2 text-sm text-coolslate">No notes yet.</p>
        )}
      </div>

      {/* Checklist: `- ` note lines not yet tasks — one tap promotes. */}
      {checklistItems.length > 0 && (
        <div className="mt-4">
          <h2 className="text-xs uppercase tracking-wide text-coolslate">From notes</h2>
          <div className="mt-2 space-y-2">
            {checklistItems.map((item) => {
              const promoted = existingTitles.has(item);
              return promoted ? null : (
                <div
                  key={item}
                  className="flex items-center gap-3 rounded-2xl bg-cloud px-4 py-3"
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 border-ice text-xs text-coolslate" />
                  <span className="flex-1 text-sm text-ink">{item}</span>
                  <button
                    type="button"
                    onClick={() => onPromoteNote(item)}
                    className="rounded-xl bg-teal px-3 py-1.5 text-xs font-medium text-cloud"
                  >
                    Make task
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="mt-4 space-y-2">
        {groupTasks.length === 0 && (
          <p className="text-sm text-coolslate">No tasks in this project yet.</p>
        )}
        {groupTasks.map((t) => {
          const done = t.status === 'done';
          const mins = minutesFor(t.title);
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => !done && onStartTask(t.title)}
              disabled={done}
              className={`flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left ${
                done ? 'bg-ice/50 opacity-60' : 'bg-cloud active:bg-ice'
              }`}
            >
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 text-xs ${
                  done ? 'border-teal bg-teal text-cloud' : 'border-ice text-coolslate'
                }`}
              >
                {done ? '✓' : ''}
              </span>
              <span className="flex-1">
                <span className={`block text-sm font-medium ${done ? 'text-coolslate' : 'text-ink'}`}>
                  {t.title}
                </span>
                {mins > 0 && (
                  <span className="block text-xs text-coolslate">{mins} min focused</span>
                )}
              </span>
              {!done && <span className="text-xs text-teal">Start</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Read-only day view opened from the week strip. Lists that day's
 *  sessions; today additionally lists open tasks. Empty days say
 *  "No sessions this day." — never a failure state, no streak shame. */
export function DayViewScreen({
  screen,
  rows,
  tasks,
  isToday,
  onBack,
}: {
  screen: Extract<Screen, { name: 'dayview' }>;
  rows: SessionRow[];
  tasks: TaskRow[];
  isToday: boolean;
  onBack: () => void;
}): JSX.Element {
  const dayStart = screen.dayStart;
  const dayEnd = dayStart + 24 * 60 * 60 * 1000;
  const daySessions = rows.filter((r) => r.startedAt >= dayStart && r.startedAt < dayEnd);
  const dateLabel = new Date(dayStart).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });
  const completedSteps = daySessions.filter(
    (r) => r.outcome === 'done' || r.outcome === 'partly_done',
  ).length;
  const totalMinutes = daySessions.reduce((sum, r) => sum + (r.actualMinutes ?? 0), 0);
  const openTasks = isToday ? tasks.filter((t) => t.status === 'open') : [];
  return (
    <div className="px-4 py-6">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-2 text-sm text-coolslate"
      >
        ← Home
      </button>
      <h1 className="mt-3 text-xl font-semibold">{isToday ? 'Today' : dateLabel}</h1>
      {daySessions.length > 0 && (
        <p className="mt-1 text-sm text-coolslate">
          {completedSteps} step{completedSteps === 1 ? '' : 's'} completed · {totalMinutes} min
          focused
        </p>
      )}
      <div className="mt-4 space-y-2">
        {daySessions.length === 0 && (
          <p className="rounded-2xl bg-cloud px-4 py-3 text-sm text-coolslate">
            No sessions this day.
          </p>
        )}
        {daySessions.map((r) => (
          <div key={r.id} className="rounded-2xl bg-cloud px-4 py-3">
            <div className="text-sm font-medium text-ink">{r.taskText}</div>
            <div className="mt-0.5 text-xs text-coolslate">
              {r.stepText}
              {(r.actualMinutes ?? 0) > 0 && ` · ${r.actualMinutes} min`}
              {r.outcome !== undefined && ` · ${OUTCOME_COPY[r.outcome]}`}
              {r.wasRescued && ' · rescued'}
            </div>
          </div>
        ))}
        {openTasks.length > 0 && (
          <>
            <p className="pt-2 text-xs uppercase tracking-wide text-coolslate">Still open</p>
            {openTasks.map((t) => (
              <div key={t.id} className="rounded-2xl bg-ice/40 px-4 py-3">
                <div className="text-sm font-medium text-ink">{t.title}</div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

const OUTCOME_COPY: Record<Outcome, string> = {
  done: 'done',
  partly_done: 'partly done',
  skipped: 'skipped',
};

// ---------------------------------------------------------------------------
// Flow controller wiring the screens to the store
// ---------------------------------------------------------------------------

export function useAnchorFlow(
  profile: BehavioralProfile,
  addRow: (r: SessionRow) => Promise<SessionRow>,
  updateRow: (r: SessionRow) => Promise<void>,
  /** All stored rows, for the end-of-task summary (total minutes etc.). */
  rows: SessionRow[] = [],
  /** Persist/clear the in-flight timer state (home navigation, v4). */
  persistence?: {
    save: (row: ActiveSessionRow) => Promise<void>;
    clear: () => Promise<void>;
    active: ActiveSessionRow | null;
  },
) {
  const [screen, setScreen] = useState<Screen>({ name: 'checkin' });
  /** Retired check-in: energy is always 'medium' in rows (kept for the
   *  schema and the low-energy blocker stat, which the outcome-screen
   *  felt tag now feeds). */
  const [energy] = useState<EnergyLevel>('medium');
  const [streaming, setStreaming] = useState(false);
  const [rescueUsed, setRescueUsed] = useState(false);
  /** Draft of the task the user is typing (lifted so the inspector can show it). */
  const [taskDraft, setTaskDraft] = useState('');
  /** True when the home screen overlays the flow WITHOUT resetting it. The
   *  underlying screen state (timer etc.) is preserved for instant resume. */
  const [homeView, setHomeView] = useState(false);
  /** Deferred-resume payload when restoring from a persisted held/running
   *  session after a reload (no in-memory flow state to return to). */
  const [pendingResume, setPendingResume] = useState<ActiveSessionRow | null>(null);
  const stallStartRef = useRef<number | null>(null);
  /** Id of the partial session row written when "I'm Stuck" fires; updated at outcome. */
  const stalledRowRef = useRef<SessionRow | null>(null);
  /** Original (pre-rescue) estimate for the current step. The rescue shrinks
   *  the displayed step to 2 minutes, but the ROW must keep the original
   *  estimate or the time multiplier learns from rescue durations. */
  const originalEstimateRef = useRef<number | null>(null);
  /** Stall seconds accumulated in refs so callbacks never read stale state. */
  const stallSecondsRef = useRef(0);
  const stallReasonsRef = useRef<StallReason[]>([]);
  /** When the current timer started (for the stall window). */
  const timerStartRef = useRef<number | null>(null);
  /** In-flight guard: a double-tapped outcome button must not insert twice. */
  const loggingRef = useRef(false);
  /** Latest timer-screen state for the row write. React StrictMode
   *  double-invokes setState updaters, so DB writes must NEVER happen
   *  inside an updater — they schedule from here (once per tap). */
  const pendingStallRowRef = useRef<SessionRow | null>(null);

  const pickEnergy = useCallback((_e: EnergyLevel) => {
    // Retired: the home chat input replaced the check-in. Kept as a no-op
    // so goBack from the task screen still lands on home.
    setScreen({ name: 'checkin' });
  }, []);

  const submitTask = useCallback(
    async (taskText: string) => {
      setStreaming(true);
      // 1.4: enter the steps screen immediately; steps stream in one by one.
      setScreen({ name: 'steps', taskText, steps: [], source: 'llm', nextStepIndex: 0 });
      let sawAnyStep = false;
      const result = await streamBreakdown({
        taskText,
        profile,
        onStep: (step) => {
          sawAnyStep = true;
          setScreen((prev) => {
            if (prev.name !== 'steps' || prev.taskText !== taskText) return prev;
            return { ...prev, steps: [...prev.steps, step] };
          });
        },
      });
      setStreaming(false);
      // Fallback steps arrive all at once; LLM steps already streamed in.
      if (!sawAnyStep || result.source === 'fallback') {
        setScreen((prev) => {
          if (prev.name !== 'steps' || prev.taskText !== taskText) return prev;
          return { ...prev, steps: result.steps, source: result.source };
        });
      }
    },
    [profile],
  );

  /** Home card tap: jump straight into the step flow with a project task.
   *  Energy defaults to the last choice (medium on Day 1) — one tap fewer
   *  between "I want to do this" and the first step. */
  const startTaskText = useCallback(
    (taskText: string) => {
      setTaskDraft('');
      // Starting from home (banner, project screen, unfinished list)
      // must leave the home overlay or the steps render is suppressed.
      setHomeView(false);
      void submitTask(taskText);
    },
    [submitTask],
  );

  const startStep = useCallback(
    (stepIndex: number) => {
      // A fresh step has no rescue in flight; clear any stale original
      // estimate from a previous step of the same task.
      originalEstimateRef.current = null;
      // Stall window is measured from timer start (2.1d): the user who sits
      // frozen for 3 minutes before tapping "stuck" stalled for 3 minutes.
      timerStartRef.current = Date.now();
      setScreen((prev) => {
        if (prev.name !== 'steps') return prev;
        const step = prev.steps[stepIndex];
        // 1.5: session timing starts here, not at outcome time.
        const startedAt = Date.now();
        // 2.2: multiplier may tighten (<1) or pad (>1); 0.5x floor.
        const estimated = step
          ? Math.max(0.5, step.estimatedMinutes * profile.timeEstimationMultiplier)
          : 5;
        const endTimestamp = startedAt + estimated * 60_000;
        // v4: persist the in-flight state so Home/reload can offer resume.
        persistence?.save({
          key: 'current',
          taskText: prev.taskText,
          steps: prev.steps,
          stepIndex,
          endTimestamp,
          startedAt,
          source: prev.source,
          held: false,
          nextStepIndex: prev.nextStepIndex,
        });
        return {
          ...prev,
          name: 'timer',
          stepIndex,
          endTimestamp,
          startedAt,
          timerEstimatedMinutes: Math.round(estimated),
          stallSeconds: 0,
          stallReasons: [],
          nextStepIndex: prev.nextStepIndex,
        };
      });
    },
    [profile.timeEstimationMultiplier, persistence],
  );

  const stuck = useCallback(
    (reason: StallReason) => {
      // 1.6: capture stall start (once) and write a partial session row
      // immediately so the rescue is durable in IndexedDB, not just state.
      // The stall window starts at TIMER start — the real stall is all the
      // time the user sat there before tapping, not just time after the tap.
      if (stallStartRef.current === null) {
        stallStartRef.current = timerStartRef.current ?? Date.now();
      }
      stallReasonsRef.current = [...stallReasonsRef.current, reason];
      const now = Date.now();

      setScreen((prev) => {
        if (prev.name !== 'timer') return prev;

        // Capture the ORIGINAL estimate before the rescue mutation so
        // logOutcome can write it into the row. The rescue changes the
        // step's estimatedMinutes to <= 2 for display/timer purposes only.
        const curBefore = prev.steps[prev.stepIndex];
        if (curBefore && originalEstimateRef.current === null) {
          originalEstimateRef.current = curBefore.estimatedMinutes;
        }

        // Shrink the current step to a 2-minute micro-action for the TIMER
        // and the display. Strip any previous rescue suffix first so repeat
        // taps never stack "just start, 2 minutes only" onto itself.
        const steps = [...prev.steps];
        const cur = steps[prev.stepIndex];
        if (cur) {
          const stripped = cur.text.split(' — just start')[0];
          steps[prev.stepIndex] = {
            ...cur,
            text: `${stripped} — just start, 2 minutes only`,
            estimatedMinutes: Math.min(cur.estimatedMinutes, 2),
          };
        }

        const partial: SessionRow = {
          // id set only when updating the existing stalled row; addSession
          // strips undefined and lets autoIncrement assign a fresh key.
          id: stalledRowRef.current?.id,
          startedAt: prev.startedAt,
          hourOfDay: new Date(prev.startedAt).getHours(),
          energy,
          taskText: prev.taskText,
          stepIndex: prev.stepIndex,
          stepText: steps[prev.stepIndex]?.text ?? '',
          // Row keeps the ORIGINAL estimate; the rescue duration lives in
          // stallSeconds/wasRescued, not in estimatedMinutes.
          estimatedMinutes: originalEstimateRef.current ?? prev.steps[prev.stepIndex]?.estimatedMinutes ?? 5,
          endTimestamp: now + RESCUE_SECONDS * 1000,
          stallSeconds: Math.round((now - stallStartRef.current!) / 1000),
          stallReasons: [...stallReasonsRef.current],
          stepCount: prev.steps.length,
          wasRescued: true,
        };
        // Schedule the DB write OUTSIDE the updater (once per tap): React
        // StrictMode double-invokes updaters, and a write inside would
        // insert duplicate partial rows.
        pendingStallRowRef.current = partial;

        return {
          ...prev,
          steps,
          endTimestamp: now + RESCUE_SECONDS * 1000,
          stallSeconds: Math.round((now - stallStartRef.current!) / 1000),
          stallReasons: [...stallReasonsRef.current],
        };
      });
      // The updater may run twice (StrictMode); the ref is idempotent so
      // exactly one write is scheduled per tap.
      if (pendingStallRowRef.current) {
        void addRow(pendingStallRowRef.current).then((saved) => {
          stalledRowRef.current = saved;
        });
        pendingStallRowRef.current = null;
      }
      setRescueUsed(true);
    },
    [energy, addRow],
  );

  const logOutcome = useCallback(
    async (outcome: Outcome, obstacle?: Obstacle, felt?: EnergyLevel) => {
      // 1A: logOutcome runs from BOTH the outcome screen (full reflection)
      // and the timer screen (plain "done" tap — no reflection in between).
      if (screen.name !== 'outcome' && screen.name !== 'timer') return;
      // Double-tap guard: a second tap lands before the screen transition
      // finishes; it must not insert a second row.
      if (loggingRef.current) return;
      loggingRef.current = true;
      try {
        const finishedAt = Date.now();
        const row: SessionRow = {
          id: stalledRowRef.current?.id, // 1.6c: update the stalled row in place
          startedAt: screen.startedAt,
          hourOfDay: new Date(screen.startedAt).getHours(),
          // Retired check-in: energy defaults to 'medium'; the outcome
          // screen's felt tag overrides it when provided.
          energy: felt ?? energy,
          taskText: screen.taskText,
          stepIndex: screen.stepIndex,
          stepText: screen.steps[screen.stepIndex]?.text ?? '',
          // Rescued rows: write the ORIGINAL estimate, not the mutated 2-minute
          // value, so the multiplier never learns from rescue durations.
          estimatedMinutes: originalEstimateRef.current ?? screen.steps[screen.stepIndex]?.estimatedMinutes ?? 5,
          endTimestamp: screen.endTimestamp,
          actualMinutes: Math.max(1, Math.round((finishedAt - screen.startedAt) / 60_000)),
          outcome,
          obstacle,
          stallSeconds: stallSecondsRef.current,
          stallReasons: [...stallReasonsRef.current],
          stepCount: screen.steps.length,
          wasRescued: rescueUsed,
        };
        if (stalledRowRef.current) {
          await updateRow(row); // put() updates by keyPath id
        } else {
          await addRow(row);
        }

        // Reset per-session tracking.
        stallSecondsRef.current = 0;
        stallReasonsRef.current = [];
        stalledRowRef.current = null;
        pendingStallRowRef.current = null;
        originalEstimateRef.current = null;
        setRescueUsed(false);
        // v4: the step resolved — the persisted in-flight timer is stale.
        void persistence?.clear();

        // 1.9: after a done/partly-done step, advance to the next step of the
        // SAME task — the one-task-at-a-time loop — instead of restarting.
        const nextIndex = screen.stepIndex + 1;
        if (outcome !== 'skipped' && nextIndex < screen.steps.length) {
          setScreen({
            name: 'steps',
            taskText: screen.taskText,
            steps: screen.steps,
            source: screen.source,
            nextStepIndex: nextIndex,
          });
          return;
        }
        // Task finished (or skipped past the end).
        if (outcome !== 'skipped') {
          // Completion summary: total minutes, steps done, rescues as wins.
          // Rows for this task INCLUDE the one just written (rows may lag by
          // a refresh, so compute from rows + this outcome when needed).
          const taskRows = rows.filter(
            (r) => r.taskText === screen.taskText && !r.simulated,
          );
          const doneCount =
            taskRows.filter((r) => r.outcome === 'done' || r.outcome === 'partly_done').length +
            (taskRows.some((r) => r.id === row.id) ? 0 : 1);
          const totalMinutes = taskRows.reduce(
            (sum, r) => sum + (r.actualMinutes ?? 0),
            row.actualMinutes ?? 0,
          );
          const rescuedCount = taskRows.filter((r) => r.wasRescued).length;
          setScreen({
            name: 'summary',
            taskText: screen.taskText,
            totalMinutes,
            stepsDone: Math.max(doneCount, outcome === 'done' || outcome === 'partly_done' ? 1 : 0),
            stepCount: screen.steps.length,
            rescuedCount,
          });
          return;
        }
        // Skipped past the end: quiet return, no victory screen.
        setScreen({ name: 'checkin' });
        setTaskDraft('');
      } finally {
        loggingRef.current = false;
      }
    },
    [screen, energy, addRow, updateRow, rescueUsed, rows, persistence],
  );

  const finishStep = useCallback(
    (feltRough: boolean) => {
      // 1.6a: accumulate in the ref (never read state set moments earlier).
      if (stallStartRef.current !== null) {
        stallSecondsRef.current += Math.round((Date.now() - stallStartRef.current) / 1000);
        stallStartRef.current = null;
      }
      timerStartRef.current = null;
      // 1A: momentum is fragile. A plain "done" tap logs the outcome and
      // jumps straight to the next step; reflection only appears when the
      // user asks for it (rough tap), got stuck, or hit the timer end.
      if (!feltRough) {
        void logOutcome('done');
        return;
      }
      setScreen((prev) => {
        if (prev.name !== 'timer') return prev;
        return {
          ...prev,
          name: 'outcome',
          stallSeconds: stallSecondsRef.current,
          stallReasons: [...stallReasonsRef.current],
        };
      });
    },
    [logOutcome],
  );

  /** From summary/wrapup: start a new task (task entry, draft cleared). */
  const setScreenTask = useCallback(() => {
    setTaskDraft('');
    setScreen({ name: 'task' });
  }, []);

  /** From summary: calm end state — no questions, no check-in. */
  const setScreenWrapup = useCallback(() => {
    setTaskDraft('');
    setScreen({ name: 'wrapup' });
  }, []);

  /** From home: open a project's task list (detail view). Leaves the home
   *  overlay so only the project screen renders (its Back returns home). */
  const setScreenProject = useCallback((projectId: number) => {
    setHomeView(false);
    setScreen({ name: 'project', projectId });
  }, []);

  /** From the week strip: open the read-only day view. */
  const setScreenDay = useCallback((dayStart: number) => {
    setScreen({ name: 'dayview', dayStart });
  }, []);

  /** Hard reset of the flow to the check-in screen (e.g. after a Demo Mode
   *  toggle, so the user never lands mid-session on stale data). */
  const resetFlow = useCallback(() => {
    stallStartRef.current = null;
    stallSecondsRef.current = 0;
    stallReasonsRef.current = [];
    stalledRowRef.current = null;
    pendingStallRowRef.current = null;
    originalEstimateRef.current = null;
    timerStartRef.current = null;
    setRescueUsed(false);
    setStreaming(false);
    setTaskDraft('');
    setHomeView(false);
    setScreen({ name: 'checkin' });
  }, []);

  /** Step back one screen. Abandoning a timer step (or an outcome mid-way)
   *  cancels any in-flight session cleanly: stall refs reset and any
   *  un-finished partial row stays as-is (never double-written). */
  const goBack = useCallback(() => {
    // Cancel any stall/rescue tracking for the abandoned step.
    stallStartRef.current = null;
    stallSecondsRef.current = 0;
    stallReasonsRef.current = [];
    stalledRowRef.current = null;
    pendingStallRowRef.current = null;
    originalEstimateRef.current = null;
    timerStartRef.current = null;
    setRescueUsed(false);
    setScreen((prev) => {
      switch (prev.name) {
        case 'task':
          return { name: 'checkin' };
        case 'steps':
          // Discard a mid-stream breakdown and start the task over.
          setStreaming(false);
          setTaskDraft(prev.taskText);
          return { name: 'task' };
        case 'timer':
        case 'outcome':
          // Back out of the active step to the task's step list, keeping
          // completed steps checked (nextStepIndex unchanged).
          return {
            name: 'steps',
            taskText: prev.taskText,
            steps: prev.steps,
            source: prev.source,
            nextStepIndex: prev.stepIndex,
          };
        case 'project':
        case 'dayview':
          return { name: 'checkin' };
        default:
          return prev;
      }
    });
  }, []);

  /** Go to the home screen WITHOUT resetting the flow — the screen state
   *  (timer etc.) survives in memory; the banner offers Resume. While a
   *  timer is active the caller first shows the keep-running/hold dialog. */
  const goHome = useCallback((hold: boolean) => {
    setHomeView(true);
    if (screen.name === 'timer' && persistence) {
      void persistence.save({
        key: 'current',
        taskText: screen.taskText,
        steps: screen.steps,
        stepIndex: screen.stepIndex,
        endTimestamp: screen.endTimestamp,
        startedAt: screen.startedAt,
        source: screen.source,
        held: hold,
        nextStepIndex: screen.nextStepIndex ?? screen.stepIndex,
      });
    }
  }, [screen, persistence]);

  /** Leave the home overlay: back to the preserved flow state. */
  const resumeFlow = useCallback(() => {
    setHomeView(false);
  }, []);

  /** Restore a persisted active session into the flow (reload or app
   *  re-entry). The absolute endTimestamp keeps the timer wall-clock
   *  accurate; timer.ts already derives remaining time from it. */
  const restoreActive = useCallback(
    (row: ActiveSessionRow) => {
      setPendingResume(null);
      setHomeView(true);
      setScreen({
        name: 'timer',
        taskText: row.taskText,
        steps: row.steps,
        stepIndex: row.stepIndex,
        endTimestamp: row.endTimestamp,
        startedAt: row.startedAt,
        timerEstimatedMinutes:
          row.steps[row.stepIndex]?.estimatedMinutes ?? 5,
        source: row.source,
        stallSeconds: 0,
        stallReasons: [],
        // Preserve the completed-prefix for the steps rail on goBack.
        nextStepIndex: row.nextStepIndex,
      } as Screen);
    },
    [],
  );

  /** Abandon a persisted active session from the home banner. */
  const abandonActive = useCallback(() => {
    void persistence?.clear();
    setPendingResume(null);
    setHomeView(false);
    resetFlow();
  }, [persistence]);

  return {
    screen,
    energy,
    streaming,
    taskDraft,
    setTaskDraft,
    pickEnergy,
    submitTask,
    startTaskText,
    startStep,
    stuck,
    finishStep,
    logOutcome,
    goBack,
    canGoBack: screen.name !== 'checkin',
    goHome,
    resumeFlow,
    restoreActive,
    abandonActive,
    homeView,
    pendingResume,
    setPendingResume,
    setScreenTask,
    setScreenWrapup,
    setScreenProject,
    setScreenDay,
    resetFlow,
  };
}

export { remainingMs };



