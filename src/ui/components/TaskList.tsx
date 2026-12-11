import { useBoard } from '../board/BoardProvider';
import { groupTasks, holderOf, stateWords, tasksInChannel, type TaskThread } from '../board/tasks';
import type { Channel } from '../../core/model';
import { LabelChips } from './LabelChips';

/** The Tasks tab: a Channel's Tasks grouped by state, Blocked first. */
export function TaskList({ channel }: { channel: Channel }) {
  const { state } = useBoard();
  const groups = groupTasks(tasksInChannel(state, channel.id));

  if (groups.length === 0) {
    return (
      <div className="thread-list">
        <p className="empty">No Tasks in #{channel.name} yet. Use New Task, or turn a Thread into a Task.</p>
      </div>
    );
  }

  return (
    <div className="thread-list">
      {groups.map((group) => (
        <section key={group.state} className="task-group" aria-label={`${stateWords[group.state]} Tasks`}>
          <h3 className="task-group-heading">
            {stateWords[group.state]} <span className="muted">{group.tasks.length}</span>
          </h3>
          <ul>
            {group.tasks.map((task) => (
              <li key={task.id}>
                <TaskRow task={task} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function TaskRow({ task }: { task: TaskThread }) {
  const { state, dispatch } = useBoard();
  const holderId = holderOf(task.task.status);
  const assigneeId = task.task.assignee;
  const dependencyCount = task.task.dependsOn.length;

  return (
    <button
      type="button"
      className="thread-row"
      data-selected={state.openThreadId === task.id}
      onClick={() => dispatch({ type: 'open-thread', threadId: task.id })}
    >
      <span className="thread-title">{task.title}</span>
      <LabelChips labels={task.labels} />
      <span className="thread-meta">
        {holderId && `Held by ${state.agents[holderId]?.name ?? 'an Agent'}`}
        {!holderId && assigneeId && `Assigned to ${state.agents[assigneeId]?.name ?? 'an Agent'}`}
        {!holderId && !assigneeId && 'No Assignee'}
        {dependencyCount > 0 && ` · ${dependencyCount} ${dependencyCount === 1 ? 'Dependency' : 'Dependencies'}`}
      </span>
    </button>
  );
}
