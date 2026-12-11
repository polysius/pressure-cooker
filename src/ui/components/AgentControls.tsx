import { useState } from 'react';
import type { Agent, Channel } from '../../core/model';
import { handOffBody, handOffTarget } from '../board/briefs';
import { api, describeError } from '../board/api';
import { useBoard } from '../board/BoardProvider';
import { channelLabel } from '../board/names';
import { sortedChannels } from '../board/state';
import type { AgentPrefill } from './NewAgentForm';
import { DEFAULT_EFFORT, EffortSelect, effortFromChoice, type EffortChoice } from './EffortSelect';
import { agentStatusText } from '../board/agentStatus';
import { StatusDot } from './StatusDot';

const MODEL_CHOICES = ['opus', 'sonnet', 'haiku'];
const DEFAULT_MODEL = '';
const OTHER_MODEL = '__other__';

interface AgentControlsProps {
  agent: Agent;
  channel: Channel | undefined;
  heldDeliveries: number;
  onHandOff: (prefill: AgentPrefill) => void;
}

/** The Home thread header's Agent half: status, model, effort, Project folder, Channel, Stop, End, Hand off. */
export function AgentControls({ agent, channel, heldDeliveries, onHandOff }: AgentControlsProps) {
  const { state } = useBoard();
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

  // The files come from the server, which has the Agent's tool calls, so the form opens once they are known.
  const handOff = async () => {
    if (!channel) return;
    const info = await api.getHandOff(agent.id);
    const target = handOffTarget(sortedChannels(state), channel);
    onHandOff({
      channelId: target.id,
      brief: handOffBody(agent.name, channel, info.files),
      projectFolder: info.projectFolder,
      handedOffFrom: agent.id,
    });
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
        <dt>Project folder</dt>
        <dd>{agent.projectFolder}</dd>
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
        {agent.status !== 'working' && channel && (
          <button type="button" disabled={busy} onClick={() => void run(handOff)}>Hand off</button>
        )}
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
  const known = agent.model === null || MODEL_CHOICES.includes(agent.model);
  const [choice, setChoice] = useState(agent.model === null ? DEFAULT_MODEL : known ? agent.model : OTHER_MODEL);
  const [typed, setTyped] = useState(known ? '' : (agent.model ?? ''));
  const [effort, setEffort] = useState<EffortChoice>(agent.effort ?? DEFAULT_EFFORT);

  const chosenModel = choice === OTHER_MODEL ? typed.trim() : choice;
  const unchanged = chosenModel === (agent.model ?? DEFAULT_MODEL) && effort === (agent.effort ?? DEFAULT_EFFORT);
  const canSave = !busy && !unchanged && (choice !== OTHER_MODEL || chosenModel !== '');

  return (
    <form
      className="model-picker"
      onSubmit={(event) => {
        event.preventDefault();
        void run(() =>
          api.setAgentChoice(agent.id, {
            model: chosenModel === DEFAULT_MODEL ? null : chosenModel,
            effort: effortFromChoice(effort),
          }),
        );
      }}
    >
      <label>
        Model
        <select value={choice} onChange={(event) => setChoice(event.target.value)}>
          <option value={DEFAULT_MODEL}>Claude Code default</option>
          {MODEL_CHOICES.map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
          <option value={OTHER_MODEL}>other</option>
        </select>
      </label>
      {choice === OTHER_MODEL && (
        <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="model name" aria-label="Model name" />
      )}
      <label>
        Effort
        <EffortSelect value={effort} onChange={setEffort} />
      </label>
      <button type="submit" disabled={!canSave}>Set model and effort</button>
      <span className="hint">Applies at the next Message.</span>
    </form>
  );
}
