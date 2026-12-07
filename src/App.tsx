import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { useAnchorStore, type DemoState } from './store';
import {
  ActiveSessionBanner,
  ActiveTaskDialog,
  CheckinScreen,
  DayViewScreen,
  OutcomeScreen,
  ProjectScreen,
  StepsScreen,
  SummaryScreen,
  TimerScreen,
  useAnchorFlow,
  WrapupScreen,
} from './ui/screens';
import {
  AdaptedPill,
  Header,
  PrivacyInspectorModal,
  ProfileMetrics,
} from './ui/common';
import { inspectPayload } from './llm/breakdown';
import { classifyMessage as classifyMessageLlm, heuristicClassify, type ClassifiedMessage } from './llm/classify';
import { remainingMs } from './timer';
import type { OutboundPayload } from './privacy/masking';

/** Midnight of today in local time (for the day view's "today" check). */
function startOfToday(): number {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export default function App(): JSX.Element {
  const {
    profile,
    rows,
    projects,
    tasks,
    activeSession,
    demoState,
    demoBusy,
    storageError,
    setDemo,
    addRow,
    updateRow,
    createProject,
    createTask,
    setTaskDone,
    updateNotes,
    removeProject,
    saveActiveSession,
    setSessionHeld,
    clearSession,
  } = useAnchorStore();
  const [inspecting, setInspecting] = useState<OutboundPayload | null>(null);
  /** Show the keep-running/hold dialog when leaving an active timer. */
  const [homeDialog, setHomeDialog] = useState(false);
  const flow = useAnchorFlow(profile, addRow, updateRow, rows, {
    save: saveActiveSession,
    clear: clearSession,
    active: activeSession,
  });

  /** Persisted session exists but the in-memory flow is at check-in (fresh
   *  load): keep the banner ready to restore on tap. */
  useEffect(() => {
    if (activeSession && flow.screen.name === 'checkin' && !flow.homeView) {
      flow.setPendingResume(activeSession);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession]);

  /** "Inbox": the parking-lot project for tasks started without a project.
   *  It feeds the home screen's Unfinished tasks section so a task left
   *  mid-flow can always be resumed. Created lazily once the DB is open
   *  (createProject no-ops before that, so the guard resets). */
  const inboxProject = projects.find((p) => p.name === 'Inbox') ?? null;
  useEffect(() => {
    if (inboxProject || storageError) return;
    if (tasks.length > 0 || projects.length > 0) {
      // DB is readable and Inbox is still absent among real projects —
      // create it once.
      void createProject('Inbox');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboxProject, projects.length, tasks.length, storageError]);

  const goHomeFromFlow = useCallback(() => {
    if (flow.screen.name === 'timer') {
      setHomeDialog(true); // ask: keep running or hold?
    } else {
      flow.goHome(false);
    }
  }, [flow]);

  /** Finishing a task in the step flow marks the matching open project task
   *  done so the home cards stay honest. */
  const markProjectTaskDone = useCallback(
    (taskText: string) => {
      const match = tasks.find((t) => t.status === 'open' && t.title === taskText);
      if (match?.id !== undefined) void setTaskDone(match.id, true);
    },
    [tasks, setTaskDone],
  );

  const toggleDemo = useCallback(() => {
    if (demoBusy) return;
    const next: DemoState = demoState === 'day14' ? 'off' : 'day14';
    void setDemo(next).then(() => {
      // Demo data changed under the flow: restart at the check-in screen.
      flow.resetFlow();
    });
  }, [demoBusy, demoState, setDemo, flow]);

  /** Classify a chat message: LLM first, local heuristic on any failure —
   *  worst case the whole message is one task (never blocks entry). */
  const classifyMessage = useCallback(
    async (taskText: string): Promise<ClassifiedMessage> => {
      const names = projects.map((p) => p.name);
      const llm = await classifyMessageLlm(taskText, names);
      return llm ?? heuristicClassify(taskText, names);
    },
    [projects],
  );

  /** File a confirmed task into its classified project (no-op when null). */
  const assignProject = useCallback(
    (taskText: string, project: string | null) => {
      if (project) {
        const match = projects.find(
          (p) => p.name.toLowerCase() === project.toLowerCase(),
        );
        if (match?.id !== undefined) {
          void createTask({ projectsId: match.id, title: taskText, status: 'open' });
          return;
        }
      }
      // No project: still file the task as open so the home screen's
      // Unfinished tasks section can offer to continue it. An "Inbox"
      // project is the parking lot for project-less tasks.
      if (inboxProject?.id !== undefined) {
        void createTask({ projectsId: inboxProject.id, title: taskText, status: 'open' });
      }
    },
    [projects, createTask, inboxProject],
  );

  /** The banner's active session: the persisted one wins (it is refreshed
   *  when goHome persists the in-memory timer). */
  const bannerSession =
    flow.homeView && flow.screen.name === 'timer' && !activeSession
      ? {
          taskText: flow.screen.taskText,
          endTimestamp: flow.screen.endTimestamp,
          held: false,
        }
      : activeSession;
  /** Resume semantics: in-memory flow state wins when the timer screen is
   *  live under the overlay; otherwise restore the persisted record. */
  const resumeFromBanner = useCallback(() => {
    if (flow.homeView && flow.screen.name === 'timer') {
      flow.resumeFlow(); // flow state was never reset
    } else if (activeSession) {
      flow.restoreActive(activeSession);
      flow.resumeFlow();
    }
  }, [flow, activeSession]);
  const abandonFromBanner = useCallback(() => {
    void clearSession();
    flow.abandonActive();
  }, [flow, clearSession]);
  const showBanner =
    bannerSession !== null &&
    (flow.homeView || (flow.screen.name === 'checkin' && activeSession !== null));

  const openInspector = useCallback(() => {
    // 3.2: show the REAL task text (active task), not a placeholder. With
    // the chat-box home, the draft lives in the CheckinScreen input only;
    // outside a flow the inspector shows the generic example.
    const taskText =
      flow.screen.name === 'steps' || flow.screen.name === 'timer' || flow.screen.name === 'outcome'
        ? flow.screen.taskText
        : 'your next task';
    setInspecting(
      inspectPayload({
        taskText,
        profile,
      }),
    );
  }, [flow, profile]);

  // 2.3: the pill renders next to the first step (the actual adapted
  // breakdown), not as a permanent global banner.
  const showPill =
    (flow.screen.name === 'steps' || flow.screen.name === 'timer') &&
    profile.adaptations.length > 0;

  return (
    <div className="mx-auto flex min-h-full w-full max-w-md flex-col">
      <Header
        demoState={demoState}
        demoBusy={demoBusy}
        onToggleDemo={toggleDemo}
        onInspect={openInspector}
        onBack={flow.goBack}
        canGoBack={flow.canGoBack}
        onHome={goHomeFromFlow}
        canGoHome={!flow.homeView && flow.screen.name !== 'checkin' && flow.screen.name !== 'wrapup'}
      />
      {storageError && (
        <div className="mx-4 mt-3 rounded-xl border border-coral bg-coral/10 p-3 text-sm text-ink">
          Storage unavailable — sessions can't be saved. Private-browsing mode or a full
          browser storage quota is usually the cause. The timer and steps still work, but
          nothing will be remembered.
        </div>
      )}
      <main className="flex-1">
        {/* Home overlay: the flow state is preserved underneath; the banner
            offers Resume back into it (or a persisted-session restore). */}
        {flow.homeView ? (
          <>
            {showBanner && bannerSession && (
              <ActiveSessionBanner
                taskText={bannerSession.taskText}
                endTimestamp={bannerSession.endTimestamp}
                held={bannerSession.held ?? false}
                onResume={resumeFromBanner}
                onAbandon={abandonFromBanner}
              />
            )}
            <CheckinScreen
                            onStartTask={flow.startTaskText}
              onClassify={classifyMessage}
              onAssignProject={assignProject}
              onCreateProject={createProject}
              onOpenProject={(projectId) => flow.setScreenProject(projectId)}
              onPickDay={(dayStart) => flow.setScreenDay(dayStart)}
              rows={rows}
              projects={projects}
              tasks={tasks}
              demoState={demoState}
            />
          </>
        ) : flow.screen.name === 'checkin' && activeSession ? (
          <>
            <ActiveSessionBanner
              taskText={activeSession.taskText}
              endTimestamp={activeSession.endTimestamp}
              held={activeSession.held}
              onResume={resumeFromBanner}
              onAbandon={abandonFromBanner}
            />
            <CheckinScreen
                            onStartTask={flow.startTaskText}
              onClassify={classifyMessage}
              onAssignProject={assignProject}
              onCreateProject={createProject}
              onOpenProject={(projectId) => flow.setScreenProject(projectId)}
              onPickDay={(dayStart) => flow.setScreenDay(dayStart)}
              rows={rows}
              projects={projects}
              tasks={tasks}
              demoState={demoState}
            />
          </>
        ) : flow.screen.name === 'checkin' ? (
          <CheckinScreen
                        onStartTask={flow.startTaskText}
              onClassify={classifyMessage}
              onAssignProject={assignProject}
              onCreateProject={createProject}
            onOpenProject={(projectId) => flow.setScreenProject(projectId)}
            onPickDay={(dayStart) => flow.setScreenDay(dayStart)}
            rows={rows}
            projects={projects}
            tasks={tasks}
            demoState={demoState}
          />
        ) : null}
        {flow.screen.name === 'steps' && !flow.homeView && (
          <>
            {showPill && <AdaptedPill profile={profile} />}
            <StepsScreen screen={flow.screen} profile={profile} onStart={flow.startStep} />
          </>
        )}
        {flow.screen.name === 'timer' && (
          <TimerScreen
            screen={flow.screen}
            onStuck={flow.stuck}
            stallSeconds={flow.screen.stallSeconds}
            stallReasons={flow.screen.stallReasons}
            onFinish={() => flow.finishStep(false)}
            onLogRough={() => flow.finishStep(true)}
          />
        )}
        {flow.screen.name === 'outcome' && (
          <OutcomeScreen screen={flow.screen} onLog={flow.logOutcome} />
        )}
        {flow.screen.name === 'summary' && (
          <SummaryScreen
            screen={flow.screen}
            onStartNew={() => flow.setScreenTask()}
            onWrapUp={() => flow.setScreenWrapup()}
            onTaskDone={() => {
              const taskText = (flow.screen as { taskText?: string }).taskText;
              if (taskText) markProjectTaskDone(taskText);
            }}
          />
        )}
        {flow.screen.name === 'wrapup' && (
          <WrapupScreen onComeBack={() => flow.setScreenTask()} />
        )}
        {flow.screen.name === 'project' && (
          <ProjectScreen
            screen={flow.screen}
            project={projects.find((p) => p.id === (flow.screen as { projectId: number }).projectId)}
            tasks={tasks}
            rows={rows}
            onStartTask={flow.startTaskText}
            onBack={() => flow.goBack()}
            onNotesChange={(notes) => {
              const pid = (flow.screen as { projectId: number }).projectId;
              void updateNotes(pid, notes);
            }}
            onPromoteNote={(title) => {
              const pid = (flow.screen as { projectId: number }).projectId;
              void createTask({ projectsId: pid, title, status: 'open' });
            }}
            onDeleteProject={(projectId) => {
              void removeProject(projectId);
              // The screen's project is gone; land back on home.
              flow.goBack();
            }}
          />
        )}
        {flow.screen.name === 'dayview' && (
          <DayViewScreen
            screen={flow.screen}
            rows={rows}
            tasks={tasks}
            isToday={flow.screen.dayStart === startOfToday()}
            onBack={() => flow.goBack()}
          />
        )}
      </main>
      <footer className="pb-4">
        {/* 2.2 win 1: no numbers during a focus session — metrics are a
            distraction mid-timer; they show on check-in/task/steps/outcome. */}
        {flow.screen.name !== 'timer' && <ProfileMetrics profile={profile} />}
      </footer>
      <PrivacyInspectorModal payload={inspecting} onClose={() => setInspecting(null)} />
      {homeDialog && flow.screen.name === 'timer' && (
        <ActiveTaskDialog
          taskText={flow.screen.taskText}
          remainingMs={remainingMs(flow.screen.endTimestamp)}
          onKeepRunning={() => {
            setHomeDialog(false);
            flow.goHome(false);
          }}
          onHold={() => {
            setHomeDialog(false);
            flow.goHome(true);
            void setSessionHeld(true);
          }}
          onCancel={() => setHomeDialog(false)}
        />
      )}
    </div>
  );
}







