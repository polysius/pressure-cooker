// The model dropdown's value: Claude Code's default, one of the named models, or text the Owner typed.

export const namedModels = ['opus', 'sonnet', 'haiku'] as const;
export type NamedModel = (typeof namedModels)[number];

export type ModelChoice =
  | { kind: 'default' }
  | { kind: 'named'; name: NamedModel }
  | { kind: 'other'; text: string };

export const defaultModelChoice: ModelChoice = { kind: 'default' };

function isNamedModel(model: string): model is NamedModel {
  return (namedModels as readonly string[]).includes(model);
}

/** A stored model, where null is Claude Code's default, as the dropdown shows it. */
export function modelChoiceFromModel(model: string | null): ModelChoice {
  const name = model?.trim() ?? '';
  if (name === '') return defaultModelChoice;
  return isNamedModel(name) ? { kind: 'named', name } : { kind: 'other', text: name };
}

/** The model to store for a choice. Other with no text is still the default. */
export function modelFromChoice(choice: ModelChoice): string | null {
  switch (choice.kind) {
    case 'default':
      return null;
    case 'named':
      return choice.name;
    case 'other':
      return choice.text.trim() === '' ? null : choice.text.trim();
  }
}

/** Whether two choices end up storing the same model, which is what decides if anything changed. */
export function sameModelChoice(a: ModelChoice, b: ModelChoice): boolean {
  return modelFromChoice(a) === modelFromChoice(b);
}
