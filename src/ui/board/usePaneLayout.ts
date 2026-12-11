import { useEffect, useState } from 'react';
import { loadPaneLayout, savePaneLayout, type PaneLayout } from './paneLayout';

/** The pane layout, remembered in storage after every change. */
export function usePaneLayout(): [PaneLayout, (change: Partial<PaneLayout>) => void] {
  const [layout, setLayout] = useState(loadPaneLayout);

  useEffect(() => {
    savePaneLayout(layout);
  }, [layout]);

  return [layout, (change) => setLayout((current) => ({ ...current, ...change }))];
}
