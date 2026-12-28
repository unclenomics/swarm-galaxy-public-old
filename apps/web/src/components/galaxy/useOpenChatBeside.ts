import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";

import { isElementOfAnyWindow } from "../../lib/ownerWindow";
import { buildThreadRouteParams } from "../../threadRoutes";
import { galaxyPanes } from "./galaxyPaneStore";
import { useGalaxyViewState } from "./galaxyViewState";

/**
 * Opens a chat beside the one the click was in. Next to the board there is room for one chat, so
 * the chats take the whole window first. Returns false outside Swarm Galaxy, where T3's own link
 * works.
 */
export function useOpenChatBeside() {
  const navigate = useNavigate();
  const [, updateView] = useGalaxyViewState();
  return (threadRef: ScopedThreadRef, clicked: EventTarget | null): boolean => {
    if (!isElementOfAnyWindow(clicked)) return false;
    const dock = clicked.closest<HTMLElement>("[data-galaxy-chat-dock]");
    if (dock === null) return false;
    if (dock.dataset.galaxyChatDock === "beside") updateView({ chatCovers: true });
    galaxyPanes.open({ kind: "server", threadRef }, "beside");
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
    return true;
  };
}
