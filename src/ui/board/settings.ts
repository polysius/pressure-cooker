// What the Settings form sends: only the fields the Owner changed.
import type { Settings } from '../../core/model';
/** The fields that differ from what the Board has. With nothing known yet, every field counts as changed. */
export function changedSettings(current: Settings | null, edited: Settings): Partial<Settings> {
  if (!current) return edited;
  const keys = Object.keys(edited) as (keyof Settings)[];
  return Object.fromEntries(keys.filter((key) => edited[key] !== current[key]).map((key) => [key, edited[key]]));
}
