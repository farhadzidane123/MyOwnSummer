import { useCallback, useState } from 'react';
import type { JSX } from 'react';
import { useAnchorStore, type DemoState } from './store';
import {
  CheckinScreen,
  OutcomeScreen,
  StepsScreen,
  SummaryScreen,
  TaskScreen,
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
import type { OutboundPayload } from './privacy/masking';

export default function App(): JSX.Element {
  const { profile, rows, demoState, demoBusy, storageError, setDemo, addRow, updateRow } = useAnchorStore();
  const [inspecting, setInspecting] = useState<OutboundPayload | null>(null);
  const flow = useAnchorFlow(profile, addRow, updateRow, rows);

  const toggleDemo = useCallback(() => {
    if (demoBusy) return;
    const next: DemoState = demoState === 'day14' ? 'off' : 'day14';
    void setDemo(next).then(() => {
      // Demo data changed under the flow: restart at the check-in screen.
      flow.resetFlow();
    });
  }, [demoBusy, demoState, setDemo, flow]);

  const openInspector = useCallback(() => {
    // 3.2: show the REAL task text (draft or active task), not a placeholder.
    const taskText =
      flow.screen.name === 'steps' || flow.screen.name === 'timer' || flow.screen.name === 'outcome'
        ? flow.screen.taskText
        : flow.taskDraft.trim() || 'your next task';
    setInspecting(
      inspectPayload({
        taskText,
        energy: flow.energy,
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
      />
      {storageError && (
        <div className="mx-4 mt-3 rounded-xl border border-coral bg-coral/10 p-3 text-sm text-ink">
          Storage unavailable — sessions can't be saved. Private-browsing mode or a full
          browser storage quota is usually the cause. The timer and steps still work, but
          nothing will be remembered.
        </div>
      )}
      <main className="flex-1">
        {flow.screen.name === 'checkin' && (
          <CheckinScreen onPick={flow.pickEnergy} rows={rows} demoState={demoState} />
        )}
        {flow.screen.name === 'task' && (
          <TaskScreen
            energy={flow.energy}
            onSubmit={flow.submitTask}
            streaming={flow.streaming}
            draft={flow.taskDraft}
            onDraftChange={flow.setTaskDraft}
          />
        )}
        {flow.screen.name === 'steps' && (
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
          />
        )}
        {flow.screen.name === 'wrapup' && (
          <WrapupScreen onComeBack={() => flow.setScreenTask()} />
        )}
      </main>
      <footer className="pb-4">
        {/* 2.2 win 1: no numbers during a focus session — metrics are a
            distraction mid-timer; they show on check-in/task/steps/outcome. */}
        {flow.screen.name !== 'timer' && <ProfileMetrics profile={profile} />}
      </footer>
      <PrivacyInspectorModal payload={inspecting} onClose={() => setInspecting(null)} />
    </div>
  );
}

