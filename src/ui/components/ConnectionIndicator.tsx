import { useBoard } from '../board/BoardProvider';

const text = {
  open: 'Connected',
  connecting: 'Connecting',
  down: 'Connection lost. Reconnecting.',
} as const;

export function ConnectionIndicator() {
  const { state } = useBoard();
  return (
    <p className="connection" data-connection={state.connection} role="status">
      <span className="connection-mark" aria-hidden="true" />
      {text[state.connection]}
    </p>
  );
}
