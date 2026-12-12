// The model and effort the Channel composer sends with a new Thread. They start from Settings' defaults, the Owner
// can change them in the dropdowns, and a change to the defaults in Settings replaces whatever was chosen.
import type { Settings } from '../../core/model';
import type { EffortChoice } from '../components/EffortSelect';
import { modelChoiceFromModel, type ModelChoice } from './modelChoice';

export interface ComposerChoice {
  model: ModelChoice;
  effort: EffortChoice;
  /** The Settings defaults this choice started from. */
  from: { defaultModel: Settings['defaultModel']; defaultEffort: Settings['defaultEffort'] };
}

/** The choice the Owner's dropdowns hold: kept while the defaults are the same, started over when they changed. */
export function followDefaults(
  current: ComposerChoice | null,
  settings: Pick<Settings, 'defaultModel' | 'defaultEffort'>,
): ComposerChoice {
  const { defaultModel, defaultEffort } = settings;
  if (current && current.from.defaultModel === defaultModel && current.from.defaultEffort === defaultEffort) return current;
  return {
    model: modelChoiceFromModel(defaultModel),
    effort: defaultEffort,
    from: { defaultModel, defaultEffort },
  };
}
