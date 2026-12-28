import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";

import { useQuietThreadShell } from "../../state/entities";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { workerTicketOf } from "./GalaxyChatList.logic";
import { openTicketOnBoard, useGalaxyTicketLinks } from "./galaxyTicketLinks";

/** The number of the ticket a chat works on. It opens that ticket on the board. */
export function GalaxyPaneTicket({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const title = useQuietThreadShell(threadRef)?.title;
  const ticket = title === undefined ? null : workerTicketOf(title);
  const name = useGalaxyTicketLinks((state) =>
    ticket === null ? undefined : state.names.get(ticket),
  );
  if (ticket === null) return null;
  const label = gt`Open ticket ${{ ticket }}`;
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={name === undefined ? label : `${label}: ${name}`}
      render={
        <button
          type="button"
          className="shrink-0 cursor-pointer rounded-xs border border-(--line-strong) px-1.5 py-px font-mono text-2xs font-semibold text-(--ink-secondary) hover:border-(--accent-50) hover:text-(--accent-80)"
          aria-label={label}
          onClick={() => openTicketOnBoard(ticket)}
          data-galaxy-pane-ticket={ticket}
        >
          {ticket}
        </button>
      }
    />
  );
}
