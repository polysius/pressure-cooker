import { useEffect, useRef, useState } from 'react';
import { loadPaneLayout, savePaneLayout, type PaneLayout } from './paneLayout';

/** The pane layout, remembered in storage after every change the Owner makes. Loading it writes nothing. */
export function usePaneLayout(): [PaneLayout, (change: Partial<PaneLayout>) => void] {
  const [layout, setLayout] = useState(loadPaneLayout);
  const latest = useRef(layout);

  const change = (partial: Partial<PaneLayout>) => {
    latest.current = { ...latest.current, ...partial };
    savePaneLayout(latest.current);
    setLayout(latest.current);
  };

  return [layout, change];
}

/** The window's width, kept current so the shown pane widths follow a resized window. */
export function useWindowWidth(): number {
  const [width, setWidth] = useState(window.innerWidth);

  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return width;
}
