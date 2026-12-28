import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { SquareArrowOutUpRightIcon } from "lucide-react";

import { popOutThread } from "../../threadPopoutActions";
import { threadPopoutsSupported } from "../../threadPopoutStore";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useGalaxyPaneStore } from "./galaxyPaneStore";
import type { GalaxyWindowId } from "./galaxyPaneWindows";

/** Where else a chat can go: a small window of its own, another Chat window, or the main chats. */
export function GalaxyPaneMoveMenu({
  threadRef,
  windowId,
  onNewWindow,
  onMove,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly windowId: GalaxyWindowId;
  /** Left out where the app cannot open another Chat window. */
  readonly onNewWindow?: (() => void) | undefined;
  readonly onMove: (windowId: GalaxyWindowId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const windows = useGalaxyPaneStore((state) => state.windows);
  const others = windows.flatMap((entry, index) =>
    entry.id === windowId || entry.folded ? [] : [{ id: entry.id, number: index + 2 }],
  );
  const canPopOut = threadRef !== null && threadPopoutsSupported;
  if (!canPopOut && onNewWindow === undefined) return null;
  const label = gt`Move to another window`;
  return (
    <Menu>
      <SharedTooltipTrigger
        side="bottom"
        label={label}
        render={
          <MenuTrigger
            render={
              <button
                type="button"
                // oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-dock-btn selector is defined in ./galaxyTheme.css
                className="ge-dock-btn shrink-0"
                aria-label={label}
                data-galaxy-pane-move=""
              />
            }
          />
        }
      >
        <SquareArrowOutUpRightIcon className="size-3.5" aria-hidden="true" />
      </SharedTooltipTrigger>
      <MenuPopup align="end">
        {canPopOut ? (
          <MenuItem onClick={() => popOutThread(threadRef, m)}>
            <MenuItemLabel>{gt`Small window of its own`}</MenuItemLabel>
          </MenuItem>
        ) : null}
        {onNewWindow ? (
          <MenuItem onClick={onNewWindow}>
            <MenuItemLabel>{gt`New Chat window`}</MenuItemLabel>
          </MenuItem>
        ) : null}
        {windowId === null ? null : (
          <MenuItem onClick={() => onMove(null)}>
            <MenuItemLabel>{gt`The main chats`}</MenuItemLabel>
          </MenuItem>
        )}
        {others.map(({ id, number }) => (
          <MenuItem key={id} onClick={() => onMove(id)}>
            <MenuItemLabel>{gt`Chat ${{ number }}`}</MenuItemLabel>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
