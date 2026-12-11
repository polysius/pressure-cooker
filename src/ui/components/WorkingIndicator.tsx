/** Under the last Message while the Thread's Agent is Working. The text comes from `workingIndicatorText`. */
export function WorkingIndicator({ text }: { text: string }) {
  return (
    <p className="working-indicator" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      {text}
    </p>
  );
}
