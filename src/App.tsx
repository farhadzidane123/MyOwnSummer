import { useCallback, useState } from 'react';
import type { JSX } from 'react';
import { useAnchorStore, type DemoState } from './store';
import { useAnchorFlow } from './ui/screens';
import {
  CheckinScreen,
  OutcomeScreen,
  StepsScreen,
  TaskScreen,
  TimerScreen,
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
  const { profile, demoState, setDemo, addRow } = useAnchorStore();
  const [inspecting, setInspecting] = useState<OutboundPayload | null>(null);
  const flow = useAnchorFlow(profile, addRow);

  const toggleDemo = useCallback(() => {
    const next: DemoState = demoState === 'day14' ? 'off' : 'day14';
    void setDemo(next);
  }, [demoState, setDemo]);

  const openInspector = useCallback(() => {
    // Show what WOULD leave the device for the task being worked on.
    const taskText =
      flow.screen.name === 'steps' || flow.screen.name === 'timer' || flow.screen.name === 'outcome'
        ? flow.screen.taskText
        : 'your next task';
    setInspecting(
      inspectPayload({
        taskText,
        energy: flow.energy,
        profile,
      }),
    );
  }, [flow, profile]);

  return (
    <div className="mx-auto flex min-h-full w-full max-w-md flex-col">
      <Header demoState={demoState} onToggleDemo={toggleDemo} onInspect={openInspector} />
      <AdaptedPill profile={profile} />
      <main className="flex-1">
        {flow.screen.name === 'checkin' && <CheckinScreen onPick={flow.pickEnergy} />}
        {flow.screen.name === 'task' && (
          <TaskScreen energy={flow.energy} profile={profile} onSubmit={flow.submitTask} streaming={flow.streaming} />
        )}
        {flow.screen.name === 'steps' && (
          <StepsScreen screen={flow.screen} onStart={flow.startStep} />
        )}
        {flow.screen.name === 'timer' && (
          <TimerScreen
            screen={flow.screen}
            onStuck={flow.stuck}
            stallSeconds={flow.stallSeconds}
            stallReasons={flow.stallReasons}
            onFinish={flow.finishStep}
          />
        )}
        {flow.screen.name === 'outcome' && (
          <OutcomeScreen screen={flow.screen} onLog={flow.logOutcome} />
        )}
      </main>
      <footer className="pb-4">
        <ProfileMetrics profile={profile} />
      </footer>
      <PrivacyInspectorModal payload={inspecting} onClose={() => setInspecting(null)} />
    </div>
  );
}
