import { useCallback, useEffect, useState } from 'react';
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
  RescueScreen,
  TimerScreen,
  useAnchorFlow,
  WrapupScreen,
} from './ui/screens';
import {
  Header,
  InsightLine,
  InsightsModal,
  PrivacyInspectorModal,
} from './ui/common';
import { inspectPayload } from './llm/breakdown';
import {
  classifyMessage as classifyMessageLlm,
  heuristicClassify,
  type ClassifiedMessage,
} from './llm/classify';
import { remainingMs } from './timer';
import type { OutboundPayload } from './privacy/masking';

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
    db,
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
  } = useAnchorStore();
  const [inspecting, setInspecting] = useState<OutboundPayload | null>(null);
  const [insightsOpen, setInsightsOpen] = useState(false);
  const [homeDialog, setHomeDialog] = useState(false);

  const flow = useAnchorFlow(profile, addRow, updateRow, rows, {
    save: saveActiveSession,
    clear: clearSession,
    active: activeSession,
  });

  useEffect(() => {
    if (activeSession && flow.screen.name === 'checkin' && !flow.homeView) {
      flow.setPendingResume(activeSession);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession]);

  const inboxProject = projects.find((p) => p.name === 'Inbox') ?? null;
  useEffect(() => {
    if (inboxProject || storageError || !db) return;
    // The Inbox must exist on a fresh DB too, or every filed task is
    // silently dropped (resolveProjectsId falls back to it).
    void createProject('Inbox');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboxProject, db, storageError]);

  const goHomeFromFlow = useCallback(() => {
    if (flow.screen.name === 'timer') {
      setHomeDialog(true);
    } else {
      flow.goHome(false);
    }
  }, [flow]);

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
      flow.resetFlow();
    });
  }, [demoBusy, demoState, setDemo, flow]);

  const classifyMessage = useCallback(
    async (taskText: string): Promise<ClassifiedMessage> => {
      const names = projects.map((p) => p.name);
      const llm = await classifyMessageLlm(taskText, names);
      return llm ?? heuristicClassify(taskText, names);
    },
    [projects],
  );

  /** Resolve the project a parsed task belongs to: name match first,
   *  Inbox parking lot as the fallback. Null when neither exists yet. */
  const resolveProjectsId = useCallback(
    (project: string | null): number | null => {
      if (project) {
        const match = projects.find(
          (p) => p.name.toLowerCase() === project.toLowerCase(),
        );
        if (match?.id !== undefined) return match.id;
      }
      return inboxProject?.id ?? null;
    },
    [projects, inboxProject],
  );

  const assignProject = useCallback(
    (taskText: string, project: string | null) => {
      const projectsId = resolveProjectsId(project);
      if (projectsId !== null) {
        void createTask({ projectsId, title: taskText, status: 'open' });
      }
    },
    [resolveProjectsId, createTask],
  );

  /** File EVERY parsed task at classification time so unchosen ones are
   *  never lost. Confirming a chip later only starts its breakdown. */
  const fileTasks = useCallback(
    (tasks: string[], project: string | null) => {
      for (const task of tasks) {
        const projectsId = resolveProjectsId(project);
        if (projectsId !== null) {
          void createTask({ projectsId, title: task, status: 'open' });
        }
      }
    },
    [resolveProjectsId, createTask],
  );

  /** Rename the pre-filed row for an edited chip (keeps id/status). */
  const renameTaskByTitle = useCallback(
    (oldTitle: string, newTitle: string, project: string | null) => {
      const projectsId = resolveProjectsId(project);
      if (projectsId === null) return;
      const match = tasks.find(
        (t) => t.projectsId === projectsId && t.status === 'open' && t.title === oldTitle,
      );
      if (match?.id !== undefined) void renameTask(match.id, newTitle);
    },
    [tasks, resolveProjectsId, renameTask],
  );

  const bannerSession =
    flow.homeView && flow.screen.name === 'timer' && !activeSession
      ? {
        taskText: flow.screen.taskText,
        endTimestamp: flow.screen.endTimestamp,
        held: false,
      }
      : activeSession;

  const resumeFromBanner = useCallback(() => {
    if (flow.homeView && flow.screen.name === 'timer') {
      flow.resumeFlow();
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
    const taskText =
      flow.screen.name === 'steps' ||
        flow.screen.name === 'timer' ||
        flow.screen.name === 'outcome'
        ? flow.screen.taskText
        : 'your next task';
    setInspecting(inspectPayload({ taskText, profile }));
  }, [flow, profile]);

  const showHome = flow.homeView || flow.screen.name === 'checkin';
  const canGoBack =
    !flow.homeView &&
    flow.screen.name !== 'checkin' &&
    flow.screen.name !== 'summary' &&
    flow.screen.name !== 'wrapup';

  return (
    <div className="mx-auto flex min-h-full w-full max-w-md flex-col">
      <Header
        demoState={demoState}
        demoBusy={demoBusy}
        onToggleDemo={toggleDemo}
        onInspect={openInspector}
        onOpenInsights={() => setInsightsOpen(true)}
        onBack={flow.goBack}
        canGoBack={canGoBack}
        onHome={goHomeFromFlow}
        canGoHome={
          !showHome &&
          flow.screen.name !== 'steps' &&
          flow.screen.name !== 'timer' &&
          flow.screen.name !== 'rescue' &&
          flow.screen.name !== 'wrapup' &&
          flow.screen.name !== 'dayview' &&
          flow.screen.name !== 'project'
        }
      />

      {storageError && (
        <div className="mx-4 mt-3 rounded-xl border border-coral bg-coral/10 p-3 text-sm text-ink">
          Storage unavailable — sessions can't be saved right now, so the timer and steps
          still work, but nothing will be remembered after you close the tab.
        </div>
      )}

      <main className="flex-1">
        {showHome ? (
          <>
            {showBanner && bannerSession && (
              <div className="px-4">
                <ActiveSessionBanner
                  taskText={bannerSession.taskText}
                  endTimestamp={bannerSession.endTimestamp}
                  held={bannerSession.held ?? false}
                  onResume={resumeFromBanner}
                  onAbandon={abandonFromBanner}
                />
              </div>
            )}
            <CheckinScreen
              initialDraft={flow.taskDraft}
              onStartTask={flow.startTaskText}
              onClassify={classifyMessage}
              onFileTasks={fileTasks}
              onRenameTask={renameTaskByTitle}
              onAssignProject={assignProject}
              onCreateProject={createProject}
              onOpenProject={(projectId) => flow.setScreenProject(projectId)}
              onPickDay={(dayStart) => flow.setScreenDay(dayStart)}
              onOpenInsights={() => setInsightsOpen(true)}
              rows={rows}
              projects={projects}
              tasks={tasks}
              profile={profile}
              demoState={demoState}
            />
          </>
        ) : flow.screen.name === 'steps' ? (
          <StepsScreen screen={flow.screen} profile={profile} onStart={flow.startStep} />
        ) : flow.screen.name === 'timer' ? (
          <TimerScreen
            screen={flow.screen}
            profile={profile}
            onStuck={flow.stuck}
            onFinish={() => flow.finishStep(false)}
            onLogRough={() => flow.finishStep(true)}
          />
        ) : flow.screen.name === 'rescue' ? (
          <RescueScreen
            screen={flow.screen}
            onAccept={flow.acceptRescue}
            onSkip={() => void flow.logOutcome('skipped')}
          />
        ) : flow.screen.name === 'outcome' ? (
          <OutcomeScreen screen={flow.screen} onLog={flow.logOutcome} />
        ) : flow.screen.name === 'summary' ? (
          <SummaryScreen
            screen={flow.screen}
            onStartNew={() => flow.setScreenTask()}
            onWrapUp={() => flow.setScreenWrapup()}
            onTaskDone={() => {
              const taskText = (flow.screen as { taskText?: string }).taskText;
              if (taskText) markProjectTaskDone(taskText);
            }}
          />
        ) : flow.screen.name === 'wrapup' ? (
          <WrapupScreen onComeBack={() => flow.setScreenTask()} />
        ) : flow.screen.name === 'project' ? (
          <ProjectScreen
            screen={flow.screen}
            project={projects.find(
              (p) => p.id === (flow.screen as { projectId: number }).projectId,
            )}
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
              flow.goBack();
            }}
          />
        ) : flow.screen.name === 'dayview' ? (
          <DayViewScreen
            screen={flow.screen}
            rows={rows}
            tasks={tasks}
            isToday={flow.screen.dayStart === startOfToday()}
            onStartTask={flow.startTaskText}
            onPickDay={(dayStart) => flow.setScreenDay(dayStart)}
          />
        ) : null}
      </main>

      <footer className="pb-5">
        {flow.screen.name === 'steps' && !flow.homeView && <InsightLine profile={profile} />}
      </footer>

      <InsightsModal
        open={insightsOpen}
        profile={profile}
        onClose={() => setInsightsOpen(false)}
      />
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