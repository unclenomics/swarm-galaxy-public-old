import { Outlet, createFileRoute, redirect, useMatches } from "@tanstack/react-router";
import { useState } from "react";

import { GalaxyPage } from "../components/galaxy/GalaxyPage";
import { GalaxyPageOver } from "../components/galaxy/GalaxyPageOver";
import { useChatsInGalaxy } from "../components/galaxy/useChatsInGalaxy";
import { ThreadRouteView } from "../components/ThreadRouteView";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import {
  isAppModalPage,
  isAppModalReturningToGalaxy,
  isGalaxyPage,
  isSidebarUtilityPage,
} from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";

function ChatRouteLayout() {
  // Render thread and Galaxy routes here so draft promotion keeps the same ChatView mounted,
  // and so the board keeps running while the address moves between chats, Settings and the pages
  // that open over Swarm Galaxy.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  const chatsInGalaxy = useChatsInGalaxy();
  const pageOverGalaxy =
    useMatches({
      select: (matches) => matches.some((match) => isSidebarUtilityPage(match.pathname)),
    }) && chatsInGalaxy;
  const galaxyRouteActive =
    useMatches({
      select: (matches) => matches.some((match) => isGalaxyPage(match.pathname)),
    }) || pageOverGalaxy;
  const [backgroundGalaxy, setBackgroundGalaxy] = useState(() =>
    modalOpen ? isAppModalReturningToGalaxy() : galaxyRouteActive,
  );
  if (!modalOpen && backgroundGalaxy !== galaxyRouteActive) {
    setBackgroundGalaxy(galaxyRouteActive);
  }
  const showGalaxy = shownTarget ? chatsInGalaxy : modalOpen ? backgroundGalaxy : galaxyRouteActive;
  return (
    <>
      {shownTarget?.kind === "server" && !modalOpen ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      {showGalaxy ? (
        <div className="relative flex min-h-0 min-w-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1" inert={modalOpen || pageOverGalaxy}>
            <GalaxyPage target={shownTarget} paused={modalOpen || pageOverGalaxy} />
          </div>
          {pageOverGalaxy ? (
            <GalaxyPageOver>
              <Outlet />
            </GalaxyPageOver>
          ) : null}
        </div>
      ) : shownTarget ? (
        <ThreadRouteView target={shownTarget} background={modalOpen} />
      ) : modalOpen ? (
        <SidebarInset className="h-(--app-shell-height)" />
      ) : (
        <Outlet />
      )}
      {modalOpen ? <Outlet /> : null}
      <GlobalVoiceInputIndicator hidden={modalOpen} />
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}
