import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { WorkflowIcon } from "lucide-react";
import { useState } from "react";

import {
  useQuietThreadShell,
  useThreadHasSubagents,
  useThreadRelationshipShells,
} from "../../state/entities";
import { ThreadRelationshipsPanel } from "../chat/ThreadRelationshipsControl";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useGalaxyPaneStore } from "./galaxyPaneStore";
import { activePaneOf, type GalaxyPaneState } from "./galaxyPaneWindows";

const activePaneId = (state: GalaxyPaneState) => activePaneOf(state)?.id ?? null;

/**
 * The chat that started this one, its helpers, its forks and where it was handed to. Shown only
 * for a chat that has any.
 */
export function GalaxyPaneRelatives({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const thread = useQuietThreadShell(threadRef);
  return threadRef === null || thread === null ? null : (
    <Relatives
      threadRef={threadRef}
      started={
        thread.lineage.parentThreadId !== null ||
        thread.forkedFrom != null ||
        thread.delegatedFrom != null
      }
    />
  );
}

function Relatives({
  threadRef,
  started,
}: {
  readonly threadRef: ScopedThreadRef;
  /** Another chat started this one. */
  readonly started: boolean;
}) {
  const gt = useGT();
  const hasHelpers = useThreadHasSubagents(threadRef);
  const related = useThreadRelationshipShells(threadRef);
  const activeId = useGalaxyPaneStore(activePaneId);
  // Opening one of them makes that chat the active one, which closes the list.
  const [openFor, setOpenFor] = useState<string | null>(null);
  if (!started && !hasHelpers && !related.some(({ id }) => id !== threadRef.threadId)) return null;
  const label = gt`Related chats`;
  return (
    <Popover
      open={openFor !== null && openFor === activeId}
      onOpenChange={(open) => setOpenFor(open ? activePaneId(useGalaxyPaneStore.getState()) : null)}
    >
      <SharedTooltipTrigger
        side="bottom"
        label={label}
        render={
          <PopoverTrigger
            render={
              <button
                type="button"
                // oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-dock-btn selector is defined in ./galaxyTheme.css
                className="ge-dock-btn shrink-0"
                aria-label={label}
                data-galaxy-pane-relatives=""
              />
            }
          />
        }
      >
        <WorkflowIcon className="size-3.5" aria-hidden="true" />
      </SharedTooltipTrigger>
      <PopoverPopup align="end" className="w-80 max-w-[calc(100vw-2rem)]">
        <PopoverTitle className="sr-only">{label}</PopoverTitle>
        <ThreadRelationshipsPanel
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          showLineage
          showSideChats
        />
      </PopoverPopup>
    </Popover>
  );
}
