import { useState } from 'react';
import type { Agent, Channel } from '../../core/model';
import { api, describeError } from '../board/api';
import { useBoard } from '../board/BoardProvider';
import { channelLabel } from '../board/names';
import { DEFAULT_EFFORT, EffortSelect, effortFromChoice, type EffortChoice } from './EffortSelect';
import { agentStatusText } from '../board/agentStatus';
import { modelChoiceFromModel, modelFromChoice, sameModelChoice, type ModelChoice } from '../board/modelChoice';
import { ModelSelect } from './ModelSelect';
import { StatusDot } from './StatusDot';

interface AgentControlsProps {
  agent: Agent;
  channel: Channel | undefined;
  heldDeliveries: number;
  /** The Thread folder the Agent works in. */
  folder: string;
}

/** The Agent Thread header's Agent half: status, model, effort, folder, Channel, Stop, End, Fresh session. */
export function AgentControls({ agent, channel, folder, heldDeliveries }: AgentControlsProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  };

  const freshSession = async () => {
    if (!window.confirm('End this Agent and start a fresh one in the same folder?')) return;
    // The Thread and the new Agent arrive over the event stream.
    await api.freshSession(agent.threadId);
  };

  return (
    <div className="agent-controls">
      <dl className="agent-facts">
        <dt>Status</dt>
        <dd className="agent-status">
          <StatusDot status={agent.status} /> {agentStatusText(agent)}
        </dd>
        <dt>Model</dt>
        <dd>{agent.model ?? 'Claude Code default'}</dd>
        <dt>Effort</dt>
        <dd>{agent.effort ?? 'Claude Code default'}</dd>
        <dt>Folder</dt>
        <dd>{folder}</dd>
        <dt>Channel</dt>
        <dd>{channel ? channelLabel(channel.name) : 'Unknown'}</dd>
      </dl>

      <div className="agent-buttons">
        {agent.status === 'working' && (
          <button type="button" disabled={busy} onClick={() => void run(() => api.stopAgent(agent.id))}>Stop</button>
        )}
        {agent.status !== 'ended' && (
          <button type="button" disabled={busy} onClick={() => void run(() => api.endAgent(agent.id))}>End</button>
        )}
        <button type="button" disabled={busy} onClick={() => void run(freshSession)}>Fresh session</button>
        <ModelPicker key={`${agent.model}/${agent.effort}`} agent={agent} busy={busy} run={run} />
      </div>

      {heldDeliveries > 0 && (
        <p className="warning">
          The loop guard is holding {heldDeliveries} Deliveries to this Agent. Your next Message here releases them.
        </p>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

interface ModelPickerProps {
  agent: Agent;
  busy: boolean;
  run: (action: () => Promise<unknown>) => Promise<void>;
}

function ModelPicker({ agent, busy, run }: ModelPickerProps) {
  const [model, setModel] = useState<ModelChoice>(modelChoiceFromModel(agent.model));
  const [effort, setEffort] = useState<EffortChoice>(agent.effort ?? DEFAULT_EFFORT);

  const unchanged = sameModelChoice(model, modelChoiceFromModel(agent.model)) && effort === (agent.effort ?? DEFAULT_EFFORT);
  const canSave = !busy && !unchanged && (model.kind !== 'other' || model.text.trim() !== '');

  return (
    <form
      className="model-picker"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() => api.setAgentChoice(agent.id, { model: modelFromChoice(model), effort: effortFromChoice(effort) }));
      }}
    >
      <label>
        Model
        <ModelSelect value={model} onChange={setModel} />
      </label>
      <label>
        Effort
        <EffortSelect value={effort} onChange={setEffort} />
      </label>
      <button type="submit" disabled={!canSave}>Set model and effort</button>
      <span className="hint">Applies at the next Message.</span>
    </form>
  );
}
