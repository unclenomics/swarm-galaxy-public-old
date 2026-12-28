import { useGT } from "gt-react";
import type { KeyboardEvent, PointerEvent } from "react";
import { useRef } from "react";

import { cn } from "../../lib/utils";
import { evenLine, moveLine, type PaneLine, paneLines, type PaneShares } from "./galaxyPaneGrid";

/** How far an arrow key moves a line. */
const KEY_STEP = 0.02;

const percent = (part: number) => `${part * 100}%`;

/** The lines between the chats. Dragging one gives the chats on one side more room. */
export function GalaxyPaneLines({
  shares,
  width,
  height,
  onMove,
  onDone,
}: {
  readonly shares: PaneShares;
  readonly width: number;
  readonly height: number;
  /** While a line is dragged. */
  readonly onMove: (shares: PaneShares) => void;
  /** With null when the drag was given up. */
  readonly onDone: (shares: PaneShares | null) => void;
}) {
  const gt = useGT();
  const drag = useRef<{ readonly at: number; readonly shares: PaneShares } | null>(null);

  const dragged = (event: PointerEvent, line: PaneLine) => {
    if (drag.current === null) return null;
    const by =
      line.column === null
        ? (event.clientY - drag.current.at) / height
        : (event.clientX - drag.current.at) / width;
    return moveLine(drag.current.shares, line, by, width, height);
  };
  const onKeyDown = (event: KeyboardEvent, line: PaneLine) => {
    const less = line.column === null ? "ArrowUp" : "ArrowLeft";
    const more = line.column === null ? "ArrowDown" : "ArrowRight";
    if (event.key !== less && event.key !== more) return;
    event.preventDefault();
    onDone(moveLine(shares, line, event.key === more ? KEY_STEP : -KEY_STEP, width, height));
  };

  return paneLines(shares).map(({ line, at, from, size, share }) => {
    const isRow = line.column === null;
    return (
      <div
        key={`${line.row}:${line.column ?? "row"}`}
        role="separator"
        tabIndex={0}
        aria-orientation={isRow ? "horizontal" : "vertical"}
        aria-label={isRow ? gt`Resize the rows of chats` : gt`Resize the chats beside this line`}
        aria-valuenow={Math.round(share * 100)}
        data-galaxy-pane-line={isRow ? "row" : "column"}
        className={cn(
          "absolute z-10 touch-none rounded-full outline-none hover:bg-(--accent-50) focus-visible:bg-(--accent-65) active:bg-(--accent-65)",
          isRow
            ? "h-1.5 -translate-y-1/2 cursor-row-resize"
            : "w-1.5 -translate-x-1/2 cursor-col-resize",
        )}
        style={
          isRow
            ? { top: percent(at), left: percent(from), width: percent(size) }
            : { left: percent(at), top: percent(from), height: percent(size) }
        }
        onKeyDown={(event) => onKeyDown(event, line)}
        onDoubleClick={() => onDone(evenLine(shares, line))}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { at: isRow ? event.clientY : event.clientX, shares };
        }}
        onPointerMove={(event) => {
          const next = dragged(event, line);
          if (next !== null) onMove(next);
        }}
        onPointerUp={(event) => {
          const next = dragged(event, line);
          const moved = drag.current !== null && next !== null;
          drag.current = null;
          if (moved) onDone(next);
        }}
        onPointerCancel={() => {
          drag.current = null;
          onDone(null);
        }}
      />
    );
  });
}
