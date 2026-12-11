import { efforts, type Effort } from '../../core/model';

/** The select's value for Claude Code's own default effort. */
export const DEFAULT_EFFORT = '';

export type EffortChoice = Effort | typeof DEFAULT_EFFORT;

export function effortFromChoice(choice: EffortChoice): Effort | null {
  return choice === DEFAULT_EFFORT ? null : choice;
}

interface EffortSelectProps {
  value: EffortChoice;
  onChange: (choice: EffortChoice) => void;
  /** False where Claude Code's default is not an answer, as in the Board's own default settings. */
  allowDefault?: boolean;
  label?: string;
  disabled?: boolean;
}

export function EffortSelect({ value, onChange, allowDefault = true, label = 'Effort', disabled = false }: EffortSelectProps) {
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as EffortChoice)}>
      {allowDefault && <option value={DEFAULT_EFFORT}>Claude Code default</option>}
      {efforts.map((effort) => (
        <option key={effort} value={effort}>{effort}</option>
      ))}
    </select>
  );
}
