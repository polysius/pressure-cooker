import type { Labels } from '../../core/model';

/** Read-only Labels, as small `key=value` chips. */
export function LabelChips({ labels }: { labels: Labels }) {
  const entries = Object.entries(labels);
  if (entries.length === 0) return null;
  return (
    <span className="chips">
      {entries.map(([key, value]) => (
        <span key={key} className="chip">{key}={value}</span>
      ))}
    </span>
  );
}
