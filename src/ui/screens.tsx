import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import type { BehavioralProfile } from '../profile/behavioralProfile';
import type { EnergyLevel, Obstacle, Outcome, ProjectRow, SessionRow, StallReason, TaskRow, ActiveSessionRow } from '../db/schema';
import { streamBreakdown, type GeneratedStep } from '../llm/breakdown';
import { compressImage, extractTasksFromImage, isImageFile, parseTaskList, taskFromFile } from '../llm/image';
import { isSpeechSupported, SpeechInput } from '../voice/speech';
import type { ClassifiedMessage } from '../llm/classify';
import { formatRemaining, remainingMs, useTimestampTimer } from '../timer';
import { WeekStrip } from './common';
import type { DemoState } from '../store';

export type Screen =
  | { name: 'checkin' }
  | { name: 'steps'; taskText: string; steps: GeneratedStep[]; source: 'llm' | 'fallback'; nextStepIndex: number }
  | { name: 'timer'; taskText: string; steps: GeneratedStep[]; stepIndex: number; endTimestamp: number; startedAt: number; timerEstimatedMinutes: number; source: 'llm' | 'fallback'; stallSeconds: number; stallReasons: StallReason[]; nextStepIndex?: number }
  | { name: 'rescue'; taskText: string; steps: GeneratedStep[]; stepIndex: number; startedAt: number; source: 'llm' | 'fallback'; reason: StallReason; microStepText: string; nextStepIndex?: number }
  | { name: 'outcome'; taskText: string; steps: GeneratedStep[]; stepIndex: number; endTimestamp: number; startedAt: number; timerEstimatedMinutes: number; source: 'llm' | 'fallback'; stallSeconds: number; stallReasons: StallReason[] }
  | { name: 'summary'; taskText: string; totalMinutes: number; stepsDone: number; stepCount: number; rescuedCount: number }
  | { name: 'wrapup' }
  | { name: 'project'; projectId: number }
  | { name: 'dayview'; dayStart: number };

const RESCUE_SECONDS = 120; // 60-second micro-action


/** Small inline icons (no extra dependency). They inherit the text color. */
const iconProps = {
  width: 20,
  height: 20,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

function PaperclipIcon(): JSX.Element {
  return (
    <svg {...iconProps}>
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}
function MicIcon(): JSX.Element {
  return (
    <svg {...iconProps}>
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" x2="12" y1="19" y2="22" />
    </svg>
  );
}
function FolderIcon(): JSX.Element {
  return (
    <svg {...iconProps} width={18} height={18}>
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </svg>
  );
}
function ArrowUpIcon(): JSX.Element {
  return (
    <svg {...iconProps} width={22} height={22} strokeWidth={2.5}>
      <path d="m5 12 7-7 7 7" />
      <path d="M12 19V5" />
    </svg>
  );
}
function CameraIcon(): JSX.Element {
  return (
    <svg {...iconProps}>
      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
      <circle cx="12" cy="13" r="3" />
    </svg>
  );
}
function FileIcon(): JSX.Element {
  return (
    <svg {...iconProps}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
    </svg>
  );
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
            <span className="font-medium">{task}</span>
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

function AnchorIcon({ size = 18 }: { size?: number }): JSX.Element {
  return (
    <svg
      {...iconProps}
      width={size}
      height={size}
      strokeWidth={2.2}
    >
      <circle cx="12" cy="5" r="3" />
      <line x1="12" x2="12" y1="22" y2="8" />
      <path d="M5 12H2a10 10 0 0 0 20 0h-3" />
    </svg>
  );
}

function SparkIcon(): JSX.Element {
  return (
    <svg {...iconProps} width={14} height={14}>
      <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
    </svg>
  );
}

/** Additive momentum card: fills up step-by-step with no 0% state and no
 *  pass/fail denominator so progress feels rewarding rather than graded. */
function MomentumCard({
  stepsToday,
  minutesToday,
}: {
  stepsToday: number;
  minutesToday: number;
}): JSX.Element {
  const r = 30;
  const C = 2 * Math.PI * r;
  // Each step fills a quarter of the ring; 4+ steps fills the ring completely.
  const fillFraction = stepsToday === 0 ? 0 : Math.min(1, stepsToday / 4);

  const statusLine =
    stepsToday === 0
      ? 'One tiny step gets the ring moving'
      : stepsToday === 1
        ? 'You started — that is the hardest part'
        : stepsToday < 4
          ? 'Steady momentum today'
          : 'Full ring today — solid pace';

  return (
    <div className="mt-6 flex items-center gap-4 rounded-2xl border border-ink/10 bg-cloud p-4 shadow-sm">
      <div className="relative flex h-16 w-16 shrink-0 items-center justify-center">
        <svg viewBox="0 0 76 76" className="h-16 w-16 -rotate-90" aria-hidden="true">
          <circle
            cx="38"
            cy="38"
            r={r}
            fill="none"
            stroke="#dce3ea"
            strokeWidth="7"
            strokeDasharray={stepsToday === 0 ? '4 4' : undefined}
          />
          {stepsToday > 0 && (
            <circle
              cx="38"
              cy="38"
              r={r}
              fill="none"
              stroke="#2b7a9b"
              strokeWidth="7"
              strokeLinecap="round"
              strokeDasharray={C}
              strokeDashoffset={C * (1 - fillFraction)}
              className="motion-safe:transition-[stroke-dashoffset] motion-safe:duration-700 motion-safe:ease-out"
            />
          )}
        </svg>
        <span className={stepsToday > 0 ? 'text-teal' : 'text-coolslate'}>
          <AnchorIcon size={20} />
        </span>
      </div>

      <div className="min-w-0 flex-1">
        {stepsToday === 0 ? (
          <>
            <div className="text-base font-semibold text-ink">Fresh slate</div>
            <div className="mt-0.5 text-xs text-coolslate">{statusLine}</div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-lg font-bold tabular-nums text-ink">
                {stepsToday} small step{stepsToday === 1 ? '' : 's'} done
              </span>
              {minutesToday > 0 && (
                <span className="rounded-full bg-teal/10 px-2 py-0.5 text-xs font-medium tabular-nums text-teal">
                  {minutesToday} min focus
                </span>
              )}
            </div>
            <div className="mt-0.5 text-xs text-coolslate">{statusLine}</div>
          </>
        )}
      </div>
    </div>
  );
}

function getContextualNudge(profile?: BehavioralProfile): string | null {
  if (!profile || profile.sessionCount === 0) return null;
  const hour = new Date().getHours();
  if (profile.bestTimeOfDay !== null && Math.abs(hour - profile.bestTimeOfDay) <= 2) {
    const period =
      profile.bestTimeOfDay < 12
        ? 'Mornings'
        : profile.bestTimeOfDay < 17
          ? 'Afternoons'
          : 'Evenings';
    return `${period} tend to go well for you`;
  }
  if (profile.stallThreshold <= 2) return "I'll keep steps extra small today";
  if (profile.timeEstimationMultiplier > 1.15) {
    return "Timers are padded a bit so there's no rush";
  }
  return profile.adaptations[0] ?? null;
}

export function CheckinScreen({
  initialDraft = '',
  onStartTask,
  onOpenProject,
  onPickDay,
  onClassify,
  onAssignProject,
  onFileTasks,
  onRenameTask,
  onCreateProject,
  onOpenInsights,
  projects,
  rows,
  tasks,
  profile,
  demoState,
}: {
  /** Pre-filled text when backing out of the steps screen. */
  initialDraft?: string;
  /** Tap an open project task -> jump straight into the step flow. */
  onStartTask: (title: string) => void;
  /** Tap a project card header -> open the project's task list. */
  onOpenProject: (projectId: number) => void;
  /** Tap a day in the week strip -> open the read-only day view. */
  onPickDay: (dayStart: number) => void;
  /** Classify the raw message (LLM with local-heuristic fallback); returns
   *  the parsed result used to render confirm chips. */
  onClassify: (taskText: string) => Promise<ClassifiedMessage>;
  /** File EVERY parsed task at classification time (project or Inbox) so
   *  unchosen ones are never lost. Confirming a chip only starts it. */
  onFileTasks: (tasks: string[], project: string | null) => void;
  /** Rename the pre-filed row for an edited chip (keeps id/status). */
  onRenameTask: (oldTitle: string, newTitle: string, project: string | null) => void;
  /** Legacy single-task filing (kept for non-classification paths). */
  onAssignProject: (taskText: string, project: string | null) => void;
  /** Create a project from the picker and select it immediately. */
  onCreateProject: (name: string) => Promise<ProjectRow | null>;
  /** Open the full "What Anchor has noticed" sheet when tapping the nudge pill. */
  onOpenInsights?: () => void;
  projects: ProjectRow[];
  rows: SessionRow[];
  tasks: TaskRow[];
  profile?: BehavioralProfile;
  demoState: DemoState;
}): JSX.Element {
  const [draft, setDraft] = useState(initialDraft);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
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
  /** Voice flow: always render the mic button so the affordance never vanishes;
   *  surface a clear message if the active browser/webview lacks Web Speech. */
  const speechSupported = useMemo(() => isSpeechSupported(), []);
  const speechRef = useRef<SpeechInput | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  /** Manually chosen project (null = auto-detect from the message). */
  const [pickedProjectId, setPickedProjectId] = useState<number | null>(null);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const projectMenuRef = useRef<HTMLDivElement>(null);
  /** Titles filed for the current parsed result, so an edited chip can
   *  rename its pre-created row instead of filing a duplicate. */
  const [filedTitles, setFiledTitles] = useState<string[]>([]);
  /** Home stays calm: one "pick up" card by default, the rest on demand. */
  const [showMore, setShowMore] = useState(false);

  useEffect(() => {
    if (initialDraft) setDraft(initialDraft);
  }, [initialDraft]);

  useEffect(() => {
    return () => {
      speechRef.current?.stop();
    };
  }, []);

  const effectiveProject = (classified: string | null): string | null => {
    if (pickedProjectId !== null) {
      return projects.find((p) => p.id === pickedProjectId)?.name ?? classified;
    }
    return classified;
  };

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
    setVoiceError(null);
    setPhotoError(null);
    setClassifying(true);
    setParsed(null);
    const result = await onClassify(text);
    // Persist EVERY parsed task now: confirm chooses which to start,
    // but nothing the classifier found may ever be lost.
    const project = effectiveProject(result.project);
    onFileTasks(result.tasks, project);
    setFiledTitles(result.tasks);
    setParsed(result);
    setClassifying(false);
  };

  const startVoice = () => {
    if (!speechSupported) {
      setVoiceError("Voice input isn't available in this browser — try Chrome or Edge.");
      return;
    }
    if (speechRef.current?.active) return;
    setVoiceError(null);
    const input = speechRef.current ?? new SpeechInput();
    speechRef.current = input;
    const typedBefore = draft.trim();
    input.start({
      onTranscript: (text) => {
        setDraft(typedBefore ? `${typedBefore} ${text}` : text);
      },
      onEnd: () => {
        setListening(false);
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

  const handleAttachment = async (file: File) => {
    if (!isImageFile(file)) {
      const taskText = taskFromFile(file);
      onFileTasks([taskText], effectiveProject(null));
      setFiledTitles([taskText]);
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
        setPhotoError("Couldn't read that photo. Try again, or just type the task.");
        return;
      }
      const tasks = parseTaskList(raw);
      if (tasks.length === 0) {
        setPhotoError("I couldn't spot any tasks in that photo.");
        return;
      }
      const project = effectiveProject(null);
      onFileTasks(tasks, project);
      setFiledTitles(tasks);
      setParsed({ intent: tasks.length > 1 ? 'multi' : 'single', tasks, project: null });
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : "Couldn't read that photo. Try again?");
    } finally {
      setPhotoBusy(false);
    }
  };

  /** Confirm a chip: the task was already filed at classification time,
   *  so this only STARTS it. An edited chip renames the filed row. */
  const confirmTask = (taskText: string, original: string | null, project: string | null) => {
    setParsed(null);
    setPickedProjectId(null);
    if (original !== null && original !== taskText && filedTitles.includes(original)) {
      onRenameTask(original, taskText, project);
    }
    onStartTask(taskText);
  };

  /** Low-friction entry chips to bypass blank-page task paralysis. */
  const prefillAndFocus = (starterText: string) => {
    setVoiceError(null);
    setDraft(starterText);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(starterText.length, starterText.length);
    });
  };

  const visibleProjects = projects.filter((p) => p.name !== 'Inbox');
  const projectsWithTasks = visibleProjects
    .map((p) => ({ project: p, tasks: tasks.filter((t) => t.projectsId === p.id) }))
    .filter((g) => g.tasks.length > 0);

  const openTasksNewestFirst = tasks
    .filter((t) => t.status === 'open')
    .sort((a, b) => b.createdAt - a.createdAt);
  const continueTask = openTasksNewestFirst[0];

  const visibleProjectIds = new Set(visibleProjects.map((p) => p.id));
  const otherUnfinished = openTasksNewestFirst
    .filter(
      (t) =>
        t.id !== continueTask?.id &&
        (t.projectsId === null || !visibleProjectIds.has(t.projectsId)),
    )
    .slice(0, 5);
  const hasMore = otherUnfinished.length > 0 || projectsWithTasks.length > 0;

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayDoneRows = rows.filter(
    (r) =>
      r.startedAt >= startOfToday.getTime() &&
      (r.outcome === 'done' || r.outcome === 'partly_done'),
  );
  const stepsToday = todayDoneRows.length;
  const minutesToday = todayDoneRows.reduce((sum, r) => sum + (r.actualMinutes ?? 0), 0);

  const adaptiveNudge = getContextualNudge(profile);
  const canSend = draft.trim().length > 0;
  const busyReading = classifying || photoBusy;

  return (
    <div className="px-4 py-5">
      {/* Primary prompt + attached adaptive reassurance pill */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight leading-snug text-ink">
          What's one thing you want to get done?
        </h1>
        <p className="mt-1 text-sm text-coolslate">
          Just one. We'll break it into tiny steps.
        </p>

        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {adaptiveNudge && (
            <button
              type="button"
              onClick={onOpenInsights}
              className="inline-flex items-center gap-1.5 rounded-full border border-teal/25 bg-teal/10 px-3 py-1 text-xs font-medium text-teal hover:bg-teal/15"
            >
              <SparkIcon />
              <span>{adaptiveNudge}</span>
            </button>
          )}
          {demoState === 'day14' && (
            <span className="rounded-full bg-amber-soft/15 px-2.5 py-1 text-xs font-medium text-amber-soft">
              Demo history active
            </span>
          )}
        </div>
      </div>

      {/* Tactile input card: two-row layout so the textarea keeps full width
          and every action button has a clean 40px+ tap target. */}
      <form
        className="mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSend) void send();
        }}
      >
        <div className="rounded-3xl border border-ink/10 bg-cloud p-3 shadow-sm transition-shadow focus-within:border-teal focus-within:ring-4 focus-within:ring-teal/15">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              if (voiceError) setVoiceError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (canSend) void send();
              }
            }}
            rows={2}
            placeholder={
              listening
                ? 'Listening… speak freely'
                : 'Type anything on your mind, or brain-dump a few things…'
            }
            aria-label="What do you want to get done?"
            className="max-h-36 w-full min-w-0 resize-none bg-transparent px-1.5 py-1 text-base leading-relaxed text-ink outline-none placeholder:text-coolslate/80"
          />

          <div className="mt-2 flex items-center justify-between gap-1 border-t border-ink/5 pt-2">
            <div className="flex items-center gap-1">
              {/* Attach photo or file */}
              <div ref={clipWrapperRef} className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setClipMenuOpen((open) => !open)}
                  disabled={photoBusy}
                  aria-label="Attach a photo or file"
                  aria-expanded={clipMenuOpen}
                  aria-haspopup="menu"
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-coolslate hover:bg-ice/60 hover:text-ink disabled:opacity-40"
                >
                  {photoBusy ? '…' : <PaperclipIcon />}
                </button>
                {clipMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Attachment options"
                    className="absolute bottom-12 left-0 z-10 w-56 overflow-hidden rounded-2xl border border-ink/10 bg-white shadow-lg"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setClipMenuOpen(false);
                        photoInputRef.current?.click();
                      }}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm text-ink hover:bg-cloud"
                    >
                      <span className="text-coolslate">
                        <CameraIcon />
                      </span>
                      <span>
                        Photo
                        <span className="block text-xs text-coolslate">Snap or pick a list</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setClipMenuOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className="flex w-full items-center gap-3 border-t border-mist px-4 py-3 text-left text-sm text-ink hover:bg-cloud"
                    >
                      <span className="text-coolslate">
                        <FileIcon />
                      </span>
                      <span>
                        File
                        <span className="block text-xs text-coolslate">
                          The file name becomes the task
                        </span>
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

              {/* Project picker */}
              <div ref={projectMenuRef} className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setProjectMenuOpen((open) => !open)}
                  aria-label="Choose a project for this task"
                  aria-expanded={projectMenuOpen}
                  aria-haspopup="menu"
                  className={`flex h-10 max-w-28 items-center gap-1.5 rounded-xl px-2.5 text-sm font-medium ${pickedProjectId !== null
                    ? 'bg-teal/10 text-teal'
                    : 'text-coolslate hover:bg-ice/60 hover:text-ink'
                    }`}
                >
                  <FolderIcon />
                  <span className="truncate">
                    {pickedProjectId !== null
                      ? projects.find((p) => p.id === pickedProjectId)?.name ?? 'Project'
                      : 'Auto'}
                  </span>
                </button>
                {projectMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Project options"
                    className="absolute bottom-12 left-0 z-10 w-56 overflow-hidden rounded-2xl border border-ink/10 bg-white shadow-lg"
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
                        I'll pick based on what you wrote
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

              {/* Always-visible Mic button */}
              <button
                type="button"
                aria-label={listening ? 'Stop voice input' : 'Speak your task'}
                aria-pressed={listening}
                onClick={() => (listening ? stopVoice() : startVoice())}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${listening
                  ? 'animate-pulse bg-ink text-cloud'
                  : speechSupported
                    ? 'text-coolslate hover:bg-ice/60 hover:text-ink'
                    : 'text-coolslate/45 hover:bg-ice/60'
                  }`}
              >
                <MicIcon />
              </button>
            </div>

            <button
              type="submit"
              disabled={!canSend}
              aria-label="Send"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-teal text-cloud shadow-sm transition-transform active:scale-95 disabled:bg-ice disabled:text-coolslate disabled:shadow-none"
            >
              <ArrowUpIcon />
            </button>
          </div>
        </div>

        {/* One-tap starter chips to overcome blank-page paralysis */}
        {!parsed && !busyReading && draft.length === 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => prefillAndFocus('Brain dump: ')}
              className="rounded-full border border-ink/10 bg-cloud px-3 py-1.5 text-xs font-medium text-ink shadow-2xs hover:border-teal/40 hover:bg-ice/50"
            >
              Brain dump everything
            </button>
            <button
              type="button"
              onClick={() =>
                continueTask
                  ? onStartTask(continueTask.title)
                  : prefillAndFocus('Do just 2 minutes of ')
              }
              className="rounded-full border border-ink/10 bg-cloud px-3 py-1.5 text-xs font-medium text-ink shadow-2xs hover:border-teal/40 hover:bg-ice/50"
            >
              {continueTask ? 'Pick something for me' : "I'm stuck — start tiny"}
            </button>
            <button
              type="button"
              onClick={() => onStartTask('5-minute desk and mind reset')}
              className="rounded-full border border-ink/10 bg-cloud px-3 py-1.5 text-xs font-medium text-ink shadow-2xs hover:border-teal/40 hover:bg-ice/50"
            >
              5-min reset
            </button>
          </div>
        )}

        {photoError && <p className="mt-2 text-sm text-coral">{photoError}</p>}
        {voiceError && <p className="mt-2 text-sm text-coral">{voiceError}</p>}
      </form>

      {busyReading && (
        <p className="mt-5 animate-pulse text-sm font-medium text-coolslate">Got it, one sec…</p>
      )}

      {parsed && (
        <div className="mt-5 space-y-2">
          {parsed.intent === 'single' ? (
            <ParsedChip
              task={parsed.tasks[0] ?? ''}
              project={effectiveProject(parsed.project)}
              onConfirm={() => confirmTask(parsed.tasks[0] ?? '', parsed.tasks[0] ?? '', effectiveProject(parsed.project))}
              onEdit={(task) => confirmTask(task, parsed.tasks[0] ?? '', effectiveProject(parsed.project))}
            />
          ) : (
            <>
              <p className="text-sm text-coolslate">
                That's a few things. All saved for later. Which one first?
              </p>
              {parsed.tasks.map((t) => (
                <ParsedChip
                  key={t}
                  task={t}
                  project={effectiveProject(parsed.project)}
                  onConfirm={() => confirmTask(t, t, effectiveProject(parsed.project))}
                  onEdit={(task) => confirmTask(task, t, effectiveProject(parsed.project))}
                />
              ))}
            </>
          )}
          <button
            type="button"
            onClick={() => setParsed(null)}
            className="text-sm text-coolslate underline-offset-4 hover:underline"
          >
            Never mind
          </button>
        </div>
      )}

      {/* Additive momentum card: visual reward without 0% / quota grading */}
      <MomentumCard stepsToday={stepsToday} minutesToday={minutesToday} />

      {/* One gentle way back in: the most recent open task */}
      {continueTask && !parsed && !busyReading && (
        <div className="mt-6">
          <div className="text-xs font-semibold uppercase tracking-wider text-coolslate">
            Pick up where you left off
          </div>
          <button
            type="button"
            onClick={() => onStartTask(continueTask.title)}
            className="mt-2 flex w-full items-center gap-3 rounded-2xl border border-ink/10 bg-cloud px-4 py-3.5 text-left shadow-sm hover:border-teal/40 active:bg-ice"
          >
            <span className="min-w-0 flex-1 truncate text-base font-medium text-ink">
              {continueTask.title}
            </span>
            <span className="shrink-0 rounded-xl bg-teal px-3.5 py-1.5 text-sm font-semibold text-cloud">
              Continue
            </span>
          </button>
        </div>
      )}

      {hasMore && (
        <button
          type="button"
          onClick={() => setShowMore((v) => !v)}
          aria-expanded={showMore}
          className="mt-4 text-sm font-medium text-coolslate underline-offset-4 hover:text-ink hover:underline"
        >
          {showMore ? 'Show less' : `See all tasks and projects (${openTasksNewestFirst.length - 1} more)`}
        </button>
      )}

      {/* Unchosen tasks from the same breakdown stay visible on Home
          without any toggle, so finishing one never hides the rest. */}
      {!showMore && otherUnfinished.length > 0 && (
        <div className="mt-3 space-y-2">
          {otherUnfinished.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onStartTask(t.title)}
              className="flex w-full items-center justify-between rounded-2xl border border-ink/5 bg-cloud px-4 py-3 text-left shadow-2xs hover:bg-ice"
            >
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                {t.title}
              </span>
              <span className="ml-3 shrink-0 text-xs font-medium text-teal">Continue</span>
            </button>
          ))}
        </div>
      )}

      {showMore && otherUnfinished.length > 0 && (
        <div className="mt-3 space-y-2">
          {otherUnfinished.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onStartTask(t.title)}
              className="flex w-full items-center justify-between rounded-2xl border border-ink/5 bg-cloud px-4 py-3 text-left shadow-2xs hover:bg-ice"
            >
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                {t.title}
              </span>
              <span className="ml-3 shrink-0 text-xs font-medium text-teal">Continue</span>
            </button>
          ))}
        </div>
      )}

      {showMore && projectsWithTasks.length > 0 && (
        <div className="mt-4 space-y-3">
          {projectsWithTasks.map(({ project, tasks: groupTasks }) => {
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
              <div
                key={project.id}
                className="rounded-2xl border border-ink/5 bg-cloud p-4 shadow-2xs"
              >
                <button
                  type="button"
                  onClick={() => project.id !== undefined && onOpenProject(project.id)}
                  className="flex w-full items-baseline justify-between text-left"
                >
                  <span className="font-semibold text-ink">{project.name}</span>
                  <span className="text-xs font-medium text-teal">{openCount} open</span>
                </button>
                <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-coolslate">
                  <span>{focusedMinutes} min focused</span>
                  <span>{completedSteps} steps done</span>
                  {doneCount > 0 && (
                    <span>
                      {doneCount} task{doneCount === 1 ? '' : 's'} finished
                    </span>
                  )}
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
      )}

      {/* Anchored week strip */}
      <div className="mt-6 rounded-2xl border border-ink/5 bg-cloud/70 px-3 py-3">
        <WeekStrip rows={rows} onPickDay={onPickDay} />
      </div>
    </div>
  );
}

function PlayIcon(): JSX.Element {
  return (
    <svg {...iconProps} width={14} height={14} fill="currentColor" stroke="none">
      <polygon points="6 4 20 12 6 20 6 4" />
    </svg>
  );
}

export function StepsScreen({
  screen,
  profile,
  onStart,
}: {
  screen: Extract<Screen, { name: 'steps' }>;
  profile: BehavioralProfile;
  onAdaptedPill?: boolean;
  onStart: (stepIndex: number) => void;
}): JSX.Element {
  const next = screen.steps[screen.nextStepIndex] ?? screen.steps[0];
  const upcomingCount = Math.max(1, Math.min(profile.stallThreshold, 6));
  const visibleSteps = screen.steps.slice(
    0,
    Math.min(screen.steps.length, screen.nextStepIndex + upcomingCount),
  );

  const rawMinutes = next?.estimatedMinutes;
  const paddedMinutes =
    rawMinutes !== undefined
      ? Math.max(1, Math.round(rawMinutes * profile.timeEstimationMultiplier))
      : undefined;

  const pacingNote =
    profile.sessionCount > 0 && profile.stallThreshold <= 2
      ? 'Kept extra small for today'
      : profile.sessionCount > 0 && profile.timeEstimationMultiplier > 1.15
        ? 'Timers padded with breathing room'
        : null;

  return (
    <div className="px-4 py-5">
      {/* Working-memory anchor: reminds the user what they're doing without feeling clinical */}
      <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-ink/10 bg-cloud px-3 py-1 text-xs text-coolslate shadow-2xs">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-teal" aria-hidden />
        <span className="truncate font-medium text-ink">{screen.taskText}</span>
      </div>

      {/* Primary header */}
      <h1 className="mt-3 text-2xl font-bold tracking-tight text-ink">
        {screen.nextStepIndex === 0 ? "Here's your first step" : 'Nice. Next tiny step'}
      </h1>
      <p className="mt-1 text-sm text-coolslate">
        {paddedMinutes !== undefined
          ? 'Just focus on this one — ignore the rest for now.'
          : 'Breaking this into small pieces…'}
      </p>

      {/* Attached pacing pill (replaces stranded footer text) */}
      {pacingNote && (
        <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-teal/25 bg-teal/10 px-3 py-1 text-xs font-medium text-teal">
          <SparkIcon />
          <span>{pacingNote}</span>
        </div>
      )}

      {/* Streaming skeleton state */}
      {visibleSteps.length === 0 && (
        <div className="mt-6 animate-pulse rounded-3xl border border-ink/10 bg-cloud p-5 shadow-sm">
          <div className="h-4 w-24 rounded-full bg-ice" />
          <div className="mt-3 h-6 w-3/4 rounded-lg bg-ice" />
          <div className="mt-4 h-9 w-32 rounded-xl bg-ice" />
        </div>
      )}

      {/* Step rail: active card is high-salience and tactile; queued steps stay calm */}
      <div className="mt-6 space-y-3">
        {visibleSteps.map((step, i) => {
          const done = i < screen.nextStepIndex;
          const isNext = i === screen.nextStepIndex;
          const estMins = Math.max(
            1,
            Math.round(step.estimatedMinutes * profile.timeEstimationMultiplier),
          );
          // Visual duration bar (capped at 15 min = 100%) so short steps visibly look tiny
          const barPct = Math.max(18, Math.min(100, Math.round((estMins / 15) * 100)));

          return (
            <div key={`${i}-${step.text}`} className="relative pl-10">
              {/* Vertical connector line */}
              {i > 0 && (
                <div
                  className={`absolute left-3.5 -top-3 h-3 w-0.5 rounded ${done ? 'bg-teal' : 'bg-ice'
                    }`}
                />
              )}

              {/* Step badge */}
              <div
                className={`absolute left-0 top-3.5 flex h-7 w-7 items-center justify-center rounded-full border-2 text-xs font-bold ${done
                  ? 'border-teal bg-teal text-cloud'
                  : isNext
                    ? 'border-teal bg-teal text-cloud shadow-xs'
                    : 'border-ice bg-cloud text-coolslate'
                  }`}
              >
                {done ? '✓' : i + 1}
              </div>

              {isNext ? (
                <button
                  type="button"
                  onClick={() => onStart(i)}
                  className="group w-full rounded-3xl bg-teal p-5 text-left text-cloud shadow-md transition-transform active:scale-[0.99]"
                >
                  <div className="flex items-center justify-between text-xs font-medium text-cloud/85">
                    <span>Step {i + 1} · Up now</span>
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <ClockIcon />
                      About {estMins} min
                    </span>
                  </div>

                  <div className="mt-2 text-lg font-semibold leading-snug text-cloud">
                    {step.text}
                  </div>

                  {/* Visual time bar for time-blind estimation */}
                  <div
                    className="mt-3.5 h-1.5 w-full overflow-hidden rounded-full bg-cloud/20"
                    aria-hidden
                  >
                    <div
                      className="h-full rounded-full bg-cloud/85"
                      style={{ width: `${barPct}%` }}
                    />
                  </div>

                  {/* High-contrast tactile start pill */}
                  <div className="mt-4 inline-flex items-center gap-2 rounded-xl bg-cloud px-4 py-2 text-sm font-semibold text-teal shadow-2xs group-hover:bg-white">
                    <PlayIcon />
                    <span>Start this step</span>
                  </div>
                </button>
              ) : (
                <div
                  className={`w-full rounded-2xl border px-4 py-3 text-left ${done
                    ? 'border-transparent bg-cloud/50 opacity-60'
                    : 'border-ink/5 bg-cloud/80'
                    }`}
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span
                      className={`text-sm font-medium leading-snug ${done ? 'text-coolslate line-through' : 'text-ink/85'
                        }`}
                    >
                      {step.text}
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-coolslate">
                      {done ? 'Done' : `~${estMins}m`}
                    </span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Subtle footer notes */}
      <div className="mt-4 space-y-1 pl-10">
        {visibleSteps.length > 0 && screen.steps.length > visibleSteps.length && (
          <p className="text-xs text-coolslate">
            +{screen.steps.length - visibleSteps.length} more tiny step
            {screen.steps.length - visibleSteps.length === 1 ? '' : 's'} queued after these.
          </p>
        )}
        {screen.source === 'fallback' && visibleSteps.length > 0 && (
          <p className="text-xs text-coolslate">Here's a simple plan to start with.</p>
        )}
      </div>
    </div>
  );
}

function PauseIcon(): JSX.Element {
  return (
    <svg {...iconProps} width={14} height={14} fill="currentColor" stroke="none">
      <rect x="6" y="4" width="4" height="16" rx="1" />
      <rect x="14" y="4" width="4" height="16" rx="1" />
    </svg>
  );
}

function EyeIcon(): JSX.Element {
  return (
    <svg {...iconProps} width={14} height={14}>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon(): JSX.Element {
  return (
    <svg {...iconProps} width={14} height={14}>
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <line x1="2" x2="22" y1="2" y2="22" />
    </svg>
  );
}

function ShrinkIcon(): JSX.Element {
  return (
    <svg {...iconProps} width={15} height={15}>
      <polyline points="4 14 10 14 10 20" />
      <polyline points="20 10 14 10 14 4" />
      <line x1="14" x2="21" y1="10" y2="3" />
      <line x1="3" x2="10" y1="21" y2="14" />
    </svg>
  );
}

function formatClock(totalSeconds: number): string {
  const abs = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(abs / 60);
  const secs = abs % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

const STALL_CHOICES: { reason: StallReason; label: string }[] = [
  { reason: 'too_big', label: 'Feels too big' },
  { reason: 'unclear', label: 'Not sure how to start' },
  { reason: 'distracted', label: 'Got distracted' },
];

export function TimerScreen({
  screen,
  profile,
  onFinish,
  onLogRough,
  onStuck,
}: {
  screen: Extract<Screen, { name: 'timer' }> & { estimatedMinutes?: number };
  profile?: BehavioralProfile;
  onFinish: () => void;
  onLogRough: () => void;
  onStuck: (reason: StallReason) => void;
}): JSX.Element {
  const step = screen.steps[screen.stepIndex] ?? screen.steps[0];
  const isRescued = screen.stallReasons.length > 0;
  const multiplier = isRescued ? 1 : (profile?.timeEstimationMultiplier ?? 1);
  const rawMinutes = screen.timerEstimatedMinutes ?? step?.estimatedMinutes ?? 3;
  const targetMinutes = Math.max(1, Math.round(rawMinutes * multiplier));
  const targetSeconds = targetMinutes * 60;

  const [paused, setPaused] = useState(false);
  const [hideDigits, setHideDigits] = useState(false);
  const [pickingReason, setPickingReason] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // Drift-free active time tracking across pauses
  const accumulatedRef = useRef(0);
  const segmentStartRef = useRef<number | null>(Date.now());

  useEffect(() => {
    accumulatedRef.current = 0;
    segmentStartRef.current = Date.now();
    setPaused(false);
    setPickingReason(false);
    setElapsedSeconds(0);
  }, [screen.stepIndex, step?.text]);

  useEffect(() => {
    if (paused) return;
    if (segmentStartRef.current === null) {
      segmentStartRef.current = Date.now();
    }
    const id = window.setInterval(() => {
      if (segmentStartRef.current === null) return;
      const live = (Date.now() - segmentStartRef.current) / 1000;
      setElapsedSeconds(accumulatedRef.current + live);
    }, 250);
    return () => window.clearInterval(id);
  }, [paused]);

  const togglePause = () => {
    if (!paused) {
      if (segmentStartRef.current !== null) {
        accumulatedRef.current += (Date.now() - segmentStartRef.current) / 1000;
        segmentStartRef.current = null;
      }
      setElapsedSeconds(accumulatedRef.current);
      setPaused(true);
    } else {
      segmentStartRef.current = Date.now();
      setPaused(false);
    }
  };

  const remainingSeconds = targetSeconds - elapsedSeconds;
  const isOvertime = remainingSeconds < 0;
  const progress = Math.min(1, elapsedSeconds / Math.max(1, targetSeconds));

  const r = 64;
  const C = 2 * Math.PI * r;
  const dashOffset = C * progress;

  return (
    <div className="px-4 py-5">
      {/* Top context bar: working-memory anchor + non-quota step badge */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex min-w-0 items-center gap-2 rounded-full border border-ink/10 bg-cloud px-3 py-1 text-xs shadow-2xs">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-teal" aria-hidden />
          <span className="truncate font-medium text-ink">{screen.taskText}</span>
        </div>
        <span className="shrink-0 rounded-full bg-teal/10 px-2.5 py-1 text-xs font-semibold text-teal">
          Step {screen.stepIndex + 1}
        </span>
      </div>

      {/* Hero action card: switches to a supportive micro-step frame after rescue */}
      <div
        className={`mt-3 rounded-3xl border p-5 shadow-sm ${
          isRescued ? 'border-teal/35 bg-teal/5' : 'border-ink/10 bg-cloud'
        }`}
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-teal">
          {isRescued && <SparkIcon />}
          <span>{isRescued ? 'Shrunk to a 1-minute start' : 'Right now — just this'}</span>
        </div>
        <h1 className="mt-1.5 text-xl font-bold leading-snug text-ink">
          {step?.text ?? 'Focus on this step'}
        </h1>
        {isRescued && (
          <p className="mt-1.5 text-xs text-coolslate">
            No pressure to finish the whole thing — just touch it for 2 minutes.
          </p>
        )}
      </div>

      {/* Calm, secondary timer ring with Pause & Hide-Digits controls */}
      <div className="mt-6 flex flex-col items-center">
        <button
          type="button"
          onClick={togglePause}
          aria-label={paused ? 'Resume timer' : 'Pause timer'}
          className="group relative flex h-40 w-40 items-center justify-center rounded-full focus:outline-none focus-visible:ring-4 focus-visible:ring-teal/20"
        >
          <svg viewBox="0 0 152 152" className="h-40 w-40 -rotate-90" aria-hidden="true">
            <circle
              cx="76"
              cy="76"
              r={r}
              fill="none"
              stroke="#dce3ea"
              strokeWidth="9"
            />
            <circle
              cx="76"
              cy="76"
              r={r}
              fill="none"
              stroke={paused ? '#94a3b8' : '#2b7a9b'}
              strokeWidth="9"
              strokeLinecap="round"
              strokeDasharray={C}
              strokeDashoffset={dashOffset}
              className="transition-[stroke-dashoffset] duration-300 ease-linear"
            />
          </svg>

          <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
            {paused ? (
              <>
                <span className="text-base font-bold text-ink">Paused</span>
                <span className="mt-0.5 text-xs text-coolslate">Tap to resume</span>
              </>
            ) : hideDigits ? (
              <>
                <span className="text-sm font-semibold text-ink">Steady pace</span>
                <span className="mt-0.5 text-xs text-coolslate">Clock hidden</span>
              </>
            ) : isOvertime ? (
              <>
                <span className="text-2xl font-bold tabular-nums text-teal">
                  +{formatClock(Math.abs(remainingSeconds))}
                </span>
                <span className="mt-0.5 text-xs text-coolslate">Extra focus time</span>
              </>
            ) : (
              <>
                <span className="text-3xl font-bold tabular-nums text-ink">
                  {formatClock(remainingSeconds)}
                </span>
                <span className="mt-0.5 text-xs text-coolslate">gentle pace</span>
              </>
            )}
          </div>
        </button>

        {/* Guilt-free Pause + Hide clock pills */}
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={togglePause}
            aria-pressed={paused}
            className="inline-flex items-center gap-1.5 rounded-full border border-ink/10 bg-cloud px-3.5 py-1.5 text-xs font-medium text-ink shadow-2xs hover:bg-ice/60"
          >
            {paused ? <PlayIcon /> : <PauseIcon />}
            <span>{paused ? 'Resume' : 'Pause'}</span>
          </button>

          <button
            type="button"
            onClick={() => setHideDigits((v) => !v)}
            aria-pressed={hideDigits}
            className="inline-flex items-center gap-1.5 rounded-full border border-ink/10 bg-cloud px-3.5 py-1.5 text-xs font-medium text-coolslate shadow-2xs hover:text-ink"
          >
            {hideDigits ? <EyeIcon /> : <EyeOffIcon />}
            <span>{hideDigits ? 'Show time' : 'Hide time'}</span>
          </button>
        </div>
      </div>

      {/* Clear, non-shaming completion & rescue actions */}
      <div className="mt-7 space-y-2.5">
        <button
          type="button"
          onClick={onFinish}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-teal px-5 py-4 text-base font-semibold text-cloud shadow-md transition-transform active:scale-[0.99]"
        >
          <CheckIcon />
          <span>I'm done with this step</span>
        </button>

        <button
          type="button"
          onClick={onLogRough}
          className="flex w-full items-center justify-center rounded-2xl border border-ink/10 bg-cloud px-5 py-3.5 text-sm font-medium text-ink shadow-2xs hover:bg-ice/50 active:scale-[0.99]"
        >
          Done — that took effort
        </button>

        {!pickingReason ? (
          <button
            type="button"
            onClick={() => {
              if (!paused) togglePause();
              setPickingReason(true);
            }}
            className="flex w-full items-center justify-center gap-2 rounded-2xl border border-teal/25 bg-teal/10 px-5 py-3.5 text-sm font-semibold text-teal hover:bg-teal/15 active:scale-[0.99]"
          >
            <ShrinkIcon />
            <span>{isRescued ? 'Still stuck — adjust' : 'Make this step smaller'}</span>
          </button>
        ) : (
          <div className="rounded-2xl border border-teal/25 bg-cloud p-3.5 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-coolslate">
                What got in the way? (1 tap)
              </span>
              <button
                type="button"
                onClick={() => setPickingReason(false)}
                className="text-xs font-medium text-coolslate hover:text-ink"
              >
                Cancel
              </button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {STALL_CHOICES.map((choice) => (
                <button
                  key={choice.reason}
                  type="button"
                  onClick={() => onStuck(choice.reason)}
                  className="rounded-full border border-ink/10 bg-mist px-3 py-1.5 text-xs font-medium text-ink hover:border-teal/40 hover:bg-teal/10 hover:text-teal"
                >
                  {choice.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const RESCUE_HEADER: Record<StallReason, { title: string; subtitle: string }> = {
  too_big: {
    title: "Let's shrink this to 60 seconds",
    subtitle: 'Forget finishing — just touch the very first piece for one minute.',
  },
  unclear: {
    title: 'One obvious first move',
    subtitle: 'No planning needed. Just do this single setup action.',
  },
  distracted: {
    title: 'Gentle 60-second reset',
    subtitle: 'No guilt. Just bring this one thing back in front of you.',
  },
};

function buildMicroStep(rawText: string, reason: StallReason): string {
  const base = rawText.replace(/\s*—\s*just.*$/i, '').trim();
  if (reason === 'unclear') {
    return `Just open the file, tab, or object for "${base}" — don't write or organize anything yet.`;
  }
  if (reason === 'distracted') {
    return `Put just "${base}" in front of you and look at it for 60 seconds.`;
  }
  return `Do just 60 seconds of "${base}" — you have full permission to stop when the minute ends.`;
}

export function RescueScreen({
  screen,
  onAccept,
  onSkip,
}: {
  screen: Extract<Screen, { name: 'rescue' }>;
  onAccept: () => void;
  onSkip: () => void;
}): JSX.Element {
  const copy = RESCUE_HEADER[screen.reason] ?? RESCUE_HEADER.too_big;

  return (
    <div className="px-4 py-6">
      {/* Working-memory anchor */}
      <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-ink/10 bg-cloud px-3 py-1 text-xs shadow-2xs">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-teal" aria-hidden />
        <span className="truncate font-medium text-ink">{screen.taskText}</span>
      </div>

      {/* Short, blame-free validation */}
      <h1 className="mt-4 text-2xl font-bold tracking-tight text-ink">{copy.title}</h1>
      <p className="mt-1 text-sm text-coolslate">{copy.subtitle}</p>

      {/* Single 60-second micro-step hero card + one primary CTA */}
      <div className="mt-6 rounded-3xl border border-teal/30 bg-cloud p-5 shadow-md">
        <div className="flex items-center justify-between text-xs font-semibold text-teal">
          <span className="inline-flex items-center gap-1.5 uppercase tracking-wider">
            <SparkIcon />
            <span>60-second micro-step</span>
          </span>
          <span className="inline-flex items-center gap-1 tabular-nums">
            <ClockIcon />
            <span>1 min</span>
          </span>
        </div>

        <p className="mt-3 text-xl font-bold leading-snug text-ink">
          {screen.microStepText}
        </p>

        <button
          type="button"
          onClick={onAccept}
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-2xl bg-teal px-5 py-4 text-base font-semibold text-cloud shadow-sm transition-transform active:scale-[0.99]"
        >
          <PlayIcon />
          <span>Try this tiny step</span>
        </button>
      </div>

      {/* Single low-pressure off-ramp */}
      <button
        type="button"
        onClick={onSkip}
        className="mt-4 w-full py-2 text-center text-sm font-medium text-coolslate underline-offset-4 hover:text-ink hover:underline"
      >
        Skip this step for now
      </button>
    </div>
  );
}

const OBSTACLE_WORDS: Record<Exclude<Obstacle, 'other'>, string> = {
  too_big: 'It felt too big',
  distracted: 'I got distracted',
  unclear: "I wasn't sure what to do",
  tired: 'I was tired',
  interrupted: 'I got interrupted',
  no_time: 'I ran out of time',
};

/** Outcomes offered during reflection. 'done' is handled by its own
 *  "I actually finished it" button — this screen only opens when the
 *  step already went sideways. */
const REFLECTION_OUTCOMES: Outcome[] = ['partly_done', 'skipped'];

export function OutcomeScreen({
  screen: _screen,
  onLog,
}: {
  screen: Extract<Screen, { name: 'outcome' }>;
  onLog: (outcome: Outcome, obstacle?: Obstacle, felt?: EnergyLevel) => void;
}): JSX.Element {
  // Two quick taps at most: what happened, then (optionally) what made it
  // hard. Obstacle tap logs immediately: one decision, no confirm step.
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  if (outcome === null) {
    return (
      <div className="px-4 py-10">
        <h1 className="text-xl font-semibold">That's okay. What happened?</h1>
        <p className="mt-1 text-sm text-coolslate">One tap, then we keep going.</p>
        <div className="mt-6 space-y-3">
          {REFLECTION_OUTCOMES.map((o) => (
            <button
              key={o}
              type="button"
              onClick={() => setOutcome(o)}
              className="w-full rounded-2xl bg-cloud px-5 py-4 text-lg font-medium text-ink active:bg-ice"
            >
              {o === 'partly_done' ? 'I got part of it done' : "I'm skipping this one"}
            </button>
          ))}
          {/* It actually finished after all — close the loop kindly. */}
          <button
            type="button"
            onClick={() => onLog('done')}
            className="w-full rounded-2xl bg-teal px-5 py-4 text-lg font-medium text-cloud"
          >
            I actually finished it
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="px-4 py-10">
      <h1 className="text-xl font-semibold">What made it hard?</h1>
      <p className="mt-1 text-sm text-coolslate">Tap one, or skip. There's no wrong answer.</p>
      <div className="mt-6 flex flex-wrap gap-2">
        {(Object.keys(OBSTACLE_WORDS) as Exclude<Obstacle, 'other'>[])
          .filter((ob) => (outcome === 'skipped' ? ob !== 'no_time' : true))
          .map((ob) => (
            <button
              key={ob}
              type="button"
              onClick={() => onLog(outcome, ob)}
              className="rounded-xl bg-cloud px-4 py-3 text-base text-ink active:bg-ice"
            >
              {OBSTACLE_WORDS[ob]}
            </button>
          ))}
      </div>
      {/* Optional felt tag: keeps the low-energy signal without another
          required question. */}
      <p className="mt-8 text-sm text-coolslate">Or, how did that feel?</p>
      <div className="mt-2 flex gap-2">
        {(['low', 'medium', 'high'] as EnergyLevel[]).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => onLog(outcome, undefined, f)}
            className="flex-1 rounded-xl bg-cloud px-3 py-3 text-sm text-ink active:bg-ice"
          >
            {f === 'low' ? 'Draining' : f === 'medium' ? 'Okay' : 'Energizing'}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={() => onLog(outcome)}
        className="mt-6 w-full rounded-2xl bg-teal px-5 py-4 text-lg font-semibold text-cloud"
      >
        Skip, keep going
      </button>
    </div>
  );
}

/** One-shot celebration for finishing a task. Pure CSS, no dependency, and
 *  hidden entirely for people who prefer reduced motion. */
function Confetti(): JSX.Element {
  const pieces = useMemo(
    () =>
      Array.from({ length: 18 }, (_, i) => ({
        left: (i * 100) / 18 + (i % 3) * 2,
        delay: (i % 6) * 0.12,
        duration: 1.8 + (i % 5) * 0.25,
        color: ['#2b7a9b', '#e0a44c', '#e8735a', '#9ccbe0'][i % 4],
        size: 6 + (i % 3) * 3,
      })),
    [],
  );
  return (
    <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 z-30 h-screen overflow-hidden">
      <style>{`@keyframes anchor-fall{0%{transform:translateY(-10vh) rotate(0deg);opacity:1}100%{transform:translateY(100vh) rotate(540deg);opacity:0}}@media (prefers-reduced-motion:reduce){.anchor-confetti{display:none}}`}</style>
      {pieces.map((p, i) => (
        <span
          key={i}
          className="anchor-confetti absolute top-0 rounded-sm"
          style={{
            left: `${p.left}%`,
            width: p.size,
            height: p.size * 1.6,
            backgroundColor: p.color,
            animation: `anchor-fall ${p.duration}s ease-in ${p.delay}s 1 both`,
          }}
        />
      ))}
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
  // Rescued steps are wins, not asterisks: getting unstuck is what got
  // them over the line, never a demerit.
  const showRescue = screen.rescuedCount > 0;
  return (
    <div className="px-4 py-10 text-center">
      <Confetti />
      <div className="text-5xl" aria-hidden>
        🎉
      </div>
      <h1 className="mt-4 text-2xl font-semibold">You did it!</h1>
      <p className="mx-auto mt-2 max-w-xs text-base text-coolslate">
        <span className="text-ink">{screen.taskText}</span> is done. That's {screen.totalMinutes}{' '}
        min of real focus.
      </p>
      <div className={`mt-6 grid gap-2 text-center ${showRescue ? 'grid-cols-3' : 'grid-cols-2'}`}>
        <div className="rounded-xl bg-cloud px-2 py-3">
          <div className="text-2xl font-semibold tabular-nums text-ink">{screen.totalMinutes}</div>
          <div className="text-xs text-coolslate">minutes</div>
        </div>
        <div className="rounded-xl bg-cloud px-2 py-3">
          <div className="text-2xl font-semibold tabular-nums text-ink">
            {screen.stepsDone}
            <span className="text-base text-coolslate">/{screen.stepCount}</span>
          </div>
          <div className="text-xs text-coolslate">steps done</div>
        </div>
        {showRescue && (
          <div className="rounded-xl bg-cloud px-2 py-3">
            <div className="text-2xl font-semibold tabular-nums text-ink">{screen.rescuedCount}</div>
            <div className="text-xs text-coolslate">
              {screen.rescuedCount === 1 ? 'time unstuck' : 'times unstuck'}
            </div>
          </div>
        )}
      </div>
      {showRescue && (
        <p className="mt-3 text-sm text-teal">Getting unstuck counts. That was the hard part.</p>
      )}
      <div className="mt-8 space-y-3">
        <button
          type="button"
          onClick={onStartNew}
          className="w-full rounded-2xl bg-teal px-5 py-4 text-lg font-semibold text-cloud"
        >
          Pick the next thing
        </button>
        <button
          type="button"
          onClick={onWrapUp}
          className="w-full rounded-2xl bg-cloud px-5 py-4 text-lg font-medium text-ink"
        >
          Stop on a win?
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
              : "Time's up. Wrap up when you're ready."}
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
              className={`flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left ${done ? 'bg-ice/50 opacity-60' : 'bg-cloud active:bg-ice'
                }`}
            >
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 text-xs ${done ? 'border-teal bg-teal text-cloud' : 'border-ice text-coolslate'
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
function CheckIcon(): JSX.Element {
  return (
    <svg {...iconProps} width={15} height={15} strokeWidth={2.5}>
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function ClockIcon(): JSX.Element {
  return (
    <svg {...iconProps} width={14} height={14}>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </svg>
  );
}

/** Day view opened from the week strip: visual cards, tactile pills,
 *  and zero streak/failure shame. */
export function DayViewScreen({
  screen,
  rows,
  tasks,
  isToday,
  onStartTask,
  onPickDay,
}: {
  screen: Extract<Screen, { name: 'dayview' }>;
  rows: SessionRow[];
  tasks: TaskRow[];
  isToday: boolean;
  onStartTask: (title: string) => void;
  onPickDay: (dayStart: number) => void;
  onBack?: () => void;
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
    <div className="px-4 py-5">
      {/* Keep the week strip handy so switching days doesn't force a trip back to Home */}
      <div className="rounded-2xl border border-ink/5 bg-cloud/70 px-3 py-2.5">
        <WeekStrip rows={rows} onPickDay={onPickDay} selectedDayStart={dayStart} />
      </div>

      {/* Day header + tactile summary pills */}
      <div className="mt-5">
        <h1 className="text-2xl font-bold tracking-tight text-ink">
          {isToday ? 'Today' : dateLabel}
        </h1>

        {daySessions.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-teal/25 bg-teal/10 px-3 py-1 text-xs font-semibold text-teal">
              <CheckIcon />
              {completedSteps} step{completedSteps === 1 ? '' : 's'} done
            </span>
            {totalMinutes > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-ink/10 bg-cloud px-3 py-1 text-xs font-medium tabular-nums text-ink">
                <ClockIcon />
                {totalMinutes} min focused
              </span>
            )}
          </div>
        )}
      </div>

      {/* Session cards */}
      <div className="mt-5 space-y-2.5">
        {daySessions.length === 0 && (
          <div className="rounded-2xl border border-ink/10 bg-cloud p-5 text-center shadow-sm">
            <p className="text-base font-medium text-ink">Nothing logged this day</p>
            <p className="mt-1 text-xs text-coolslate">
              {isToday
                ? 'One tiny step is plenty whenever you are ready.'
                : 'Quiet days count too — no streaks to break here.'}
            </p>
          </div>
        )}

        {daySessions.map((r) => {
          const isDone = r.outcome === 'done' || r.outcome === 'partly_done';
          return (
            <div
              key={r.id}
              className="flex items-start gap-3 rounded-2xl border border-ink/10 bg-cloud p-4 shadow-sm"
            >
              <span
                aria-hidden
                className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${isDone ? 'bg-teal/15 text-teal' : 'bg-ice text-coolslate'
                  }`}
              >
                {isDone ? <CheckIcon /> : '•'}
              </span>

              <div className="min-w-0 flex-1">
                <div className="text-base font-semibold leading-snug text-ink">
                  {r.taskText}
                </div>
                {r.stepText && (
                  <div className="mt-0.5 text-sm leading-snug text-coolslate">
                    {r.stepText}
                  </div>
                )}

                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {(r.actualMinutes ?? 0) > 0 && (
                    <span className="rounded-lg bg-mist px-2 py-0.5 text-xs font-medium tabular-nums text-ink">
                      {r.actualMinutes} min
                    </span>
                  )}
                  {r.outcome === 'partly_done' && (
                    <span className="rounded-lg bg-mist px-2 py-0.5 text-xs text-coolslate">
                      Partly done
                    </span>
                  )}
                  {r.wasRescued && (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-teal/10 px-2 py-0.5 text-xs font-medium text-teal">
                      <SparkIcon />
                      Got unstuck
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {/* Actionable open tasks when viewing Today */}
        {openTasks.length > 0 && (
          <div className="pt-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-coolslate">
              Still open today
            </div>
            <div className="mt-2 space-y-2">
              {openTasks.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onStartTask(t.title)}
                  className="flex w-full items-center gap-3 rounded-2xl border border-ink/10 bg-cloud px-4 py-3.5 text-left shadow-sm hover:border-teal/40 active:bg-ice"
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                    {t.title}
                  </span>
                  <span className="shrink-0 rounded-xl bg-teal px-3 py-1.5 text-xs font-semibold text-cloud">
                    Start
                  </span>
                </button>
              ))}
            </div>
          </div>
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
      if (stallStartRef.current === null) {
        stallStartRef.current = timerStartRef.current ?? Date.now();
      }
      stallReasonsRef.current = [...stallReasonsRef.current, reason];
      const now = Date.now();

      setScreen((prev) => {
        if (prev.name !== 'timer') return prev;

        const curBefore = prev.steps[prev.stepIndex];
        if (curBefore && originalEstimateRef.current === null) {
          originalEstimateRef.current = curBefore.estimatedMinutes;
        }

        const microStepText = curBefore
          ? buildMicroStep(curBefore.text, reason)
          : 'Just open what you need and look at it for 60 seconds.';

        const steps = [...prev.steps];
        if (curBefore) {
          steps[prev.stepIndex] = {
            ...curBefore,
            text: microStepText,
            estimatedMinutes: 1,
          };
        }

        const partial: SessionRow = {
          id: stalledRowRef.current?.id,
          startedAt: prev.startedAt,
          hourOfDay: new Date(prev.startedAt).getHours(),
          energy,
          taskText: prev.taskText,
          stepIndex: prev.stepIndex,
          stepText: microStepText,
          estimatedMinutes: originalEstimateRef.current ?? curBefore?.estimatedMinutes ?? 5,
          endTimestamp: now + RESCUE_SECONDS * 1000,
          stallSeconds: Math.round((now - stallStartRef.current!) / 1000),
          stallReasons: [...stallReasonsRef.current],
          stepCount: prev.steps.length,
          wasRescued: true,
        };
        pendingStallRowRef.current = partial;

        return {
          name: 'rescue',
          taskText: prev.taskText,
          steps,
          stepIndex: prev.stepIndex,
          startedAt: prev.startedAt,
          source: prev.source,
          reason,
          microStepText,
          nextStepIndex: prev.nextStepIndex,
        };
      });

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

  const acceptRescue = useCallback(() => {
    const now = Date.now();
    setScreen((prev) => {
      if (prev.name !== 'rescue') return prev;
      const endTimestamp = now + RESCUE_SECONDS * 1000;
      const stallSeconds = stallStartRef.current
        ? Math.round((now - stallStartRef.current) / 1000)
        : 0;
      persistence?.save({
        key: 'current',
        taskText: prev.taskText,
        steps: prev.steps,
        stepIndex: prev.stepIndex,
        endTimestamp,
        startedAt: prev.startedAt,
        source: prev.source,
        held: false,
        nextStepIndex: prev.nextStepIndex ?? prev.stepIndex,
      });
      return {
        name: 'timer',
        taskText: prev.taskText,
        steps: prev.steps,
        stepIndex: prev.stepIndex,
        endTimestamp,
        startedAt: prev.startedAt,
        timerEstimatedMinutes: 1,
        source: prev.source,
        stallSeconds,
        stallReasons: [...stallReasonsRef.current],
        nextStepIndex: prev.nextStepIndex,
      };
    });
  }, [persistence]);

  const logOutcome = useCallback(
    async (outcome: Outcome, obstacle?: Obstacle, felt?: EnergyLevel) => {
      // 1A: logOutcome runs from BOTH the outcome screen (full reflection)
      // and the timer screen (plain "done" tap — no reflection in between).
      if (screen.name !== 'outcome' && screen.name !== 'timer' && screen.name !== 'rescue') return;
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
          endTimestamp: screen.name === 'rescue' ? finishedAt : screen.endTimestamp,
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

  /** From summary/wrapup: start a new task. The chat box on home is the
   *  task entry point now — the dedicated task screen was removed. */
  const setScreenTask = useCallback(() => {
    setTaskDraft('');
    setHomeView(false);
    setScreen({ name: 'checkin' });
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
        case 'steps':
          // Back out of a breakdown: home is the task entry point now
          // (the dedicated task screen was removed), and the draft is
          // pre-filled so typing continues where the task text left off.
          setStreaming(false);
          setTaskDraft(prev.taskText);
          setHomeView(false);
          return { name: 'checkin' };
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
        case 'timer':
        case 'rescue':
        case 'outcome':
          return {
            name: 'steps',
            taskText: prev.taskText,
            steps: prev.steps,
            source: prev.source,
            nextStepIndex: prev.stepIndex,
          };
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
    acceptRescue,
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