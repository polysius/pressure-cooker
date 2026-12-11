import { useBoard } from '../board/BoardProvider';
import { badgeText, type TaskThread } from '../board/tasks';

/** The Task state in words, with the holder for Claimed and Blocked. The data-state attribute only tints it. */
export function TaskBadge({ task }: { task: TaskThread }) {
  const { state } = useBoard();
  return (
    <span className="task-badge" data-state={task.task.status.state}>
      {badgeText(task.task.status, state)}
    </span>
  );
}
