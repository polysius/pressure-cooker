// What the Settings form sends: only the fields the Owner changed.
import type { Settings } from '../../core/model';

/** Fields that hold an object are compared by value, since the form copies them. */
function sameValue(a: unknown, b: unknown): boolean {
  return typeof a === 'object' && a !== null ? JSON.stringify(a) === JSON.stringify(b) : a === b;
}

/** The fields that differ from what the Board has. With nothing known yet, every field counts as changed. */
export function changedSettings(current: Settings | null, edited: Settings): Partial<Settings> {
  if (!current) return edited;
  const keys = Object.keys(edited) as (keyof Settings)[];
  return Object.fromEntries(keys.filter((key) => !sameValue(edited[key], current[key])).map((key) => [key, edited[key]]));
}
