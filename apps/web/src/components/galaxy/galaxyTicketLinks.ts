import { useEffect, useEffectEvent, type RefObject } from "react";
import { create } from "zustand";

import { resolvePostMessageOrigin } from "../../lib/gamepadNav";
import { shownChatTitle } from "./GalaxyChatList.logic";

interface GalaxyTicketLinks {
  /** Names of the tickets the board shows, by ticket number. */
  readonly names: ReadonlyMap<string, string>;
  /** The ticket a chat asked the board to open. A new object asks again. */
  readonly asked: { readonly ticket: string } | null;
}

export const useGalaxyTicketLinks = create<GalaxyTicketLinks>(() => ({
  names: new Map(),
  asked: null,
}));

/** Keeps the names the board sent. */
export function setTicketNames(names: ReadonlyMap<string, string>): void {
  useGalaxyTicketLinks.setState({ names });
}

/** The name the chat list shows for a chat with this title. */
export function useShownChatTitle(title: string): string {
  return useGalaxyTicketLinks((state) => shownChatTitle(title, state.names));
}

export function openTicketOnBoard(ticket: string): void {
  useGalaxyTicketLinks.setState({ asked: { ticket } });
}

/** Passes tickets that a chat opens on to the board, and brings the board into view for them. */
export function useTicketsOpenOnBoard({
  frameRef,
  showBoard,
}: {
  readonly frameRef: RefObject<HTMLIFrameElement | null>;
  /** Left out for a board that opens no tickets, such as the backlog in its own window. */
  readonly showBoard: (() => void) | undefined;
}): void {
  const asked = useGalaxyTicketLinks((state) => state.asked);
  const open = useEffectEvent((ticket: string) => {
    const frame = frameRef.current;
    if (!frame?.contentWindow || showBoard === undefined) return;
    useGalaxyTicketLinks.setState({ asked: null });
    showBoard();
    frame.contentWindow.postMessage(
      { type: "sg-open-ticket", id: ticket },
      resolvePostMessageOrigin(frame.src, window.location.href),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the board is another page, which only takes messages
  useEffect(() => {
    if (asked !== null) open(asked.ticket);
  }, [asked]);
}
