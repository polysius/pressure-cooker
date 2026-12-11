import { useRef, type KeyboardEvent, type PointerEvent } from 'react';

/** How far an arrow key moves the pane, in pixels. */
const KEY_STEP = 16;

interface ResizeHandleProps {
  label: string;
  width: number;
  min: number;
  max: number;
  defaultWidth: number;
  /** Which way the pane grows when the handle moves right: a sidebar grows with it, a pane on the right shrinks. */
  growsRightward: boolean;
  onResize: (width: number) => void;
  /** Where in the grid the handle sits. */
  className: string;
}

/** A draggable divider for the pane next to it. Arrow keys resize it and a double-click resets it. */
export function ResizeHandle({ label, width, min, max, defaultWidth, growsRightward, onResize, className }: ResizeHandleProps) {
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);
  const direction = growsRightward ? 1 : -1;
  const clamp = (value: number) => Math.min(max, Math.max(min, value));

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startWidth: width };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    onResize(clamp(drag.current.startWidth + direction * (event.clientX - drag.current.startX)));
  };

  const endDrag = () => {
    drag.current = null;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const towardsRight = event.key === 'ArrowRight' ? 1 : -1;
    onResize(clamp(width + direction * towardsRight * KEY_STEP));
  };

  return (
    <div
      className={`resize-handle ${className}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onResize(clamp(defaultWidth))}
    />
  );
}
