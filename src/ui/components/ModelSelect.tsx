import { defaultModelChoice, modelChoiceFromModel, namedModels, type ModelChoice, type NamedModel } from '../board/modelChoice';

const DEFAULT_VALUE = 'default';
const OTHER_VALUE = 'other';

interface ModelSelectProps {
  value: ModelChoice;
  onChange: (choice: ModelChoice) => void;
  label?: string;
  disabled?: boolean;
}

function choiceFromSelect(value: string, current: ModelChoice): ModelChoice {
  if (value === DEFAULT_VALUE) return defaultModelChoice;
  if (value === OTHER_VALUE) return current.kind === 'other' ? current : { kind: 'other', text: '' };
  return modelChoiceFromModel(value as NamedModel);
}

function selectValue(choice: ModelChoice): string {
  switch (choice.kind) {
    case 'default':
      return DEFAULT_VALUE;
    case 'named':
      return choice.name;
    case 'other':
      return OTHER_VALUE;
  }
}

/** The model dropdown: Claude Code's default, a named model, or Other with a text box. */
export function ModelSelect({ value, onChange, label = 'Model', disabled = false }: ModelSelectProps) {
  return (
    <span className="model-select">
      <select aria-label={label} value={selectValue(value)} disabled={disabled} onChange={(event) => onChange(choiceFromSelect(event.target.value, value))}>
        <option value={DEFAULT_VALUE}>Claude Code default</option>
        {namedModels.map((name) => (
          <option key={name} value={name}>{name}</option>
        ))}
        <option value={OTHER_VALUE}>Other</option>
      </select>
      {value.kind === 'other' && (
        <input
          value={value.text}
          disabled={disabled}
          onChange={(event) => onChange({ kind: 'other', text: event.target.value })}
          placeholder="model name"
          aria-label={`${label} name`}
        />
      )}
    </span>
  );
}
