import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { MessagesSquareIcon, PanelLeftIcon, RotateCwIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { GALAXY_VIEW_NAME } from "../../state/galaxy";
import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset, useOptionalSidebar } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { GalaxyChatDock } from "./GalaxyChatDock";
import { environmentSupportsGalaxyBoard } from "./galaxyShell";
import { GalaxyNativeBoard } from "./GalaxyNativeBoard";
import { useGalaxyViewState } from "./galaxyViewState";

/** The board keeps its whole width below this (including Steam Deck 1280x800); chat opens as an overlay. */
const COLLAPSE_CHAT_BELOW_PX = 1440;

function NativeBoardUnavailableState({
  label,
  onRetry,
  onOpenSettings,
}: {
  readonly label: string;
  readonly onRetry: () => void;
  readonly onOpenSettings: () => void;
}) {
  const gt = useGT();
  return (
    <Empty className="size-full" data-galaxy-board-unavailable="">
      <EmptyHeader className="max-w-md">
        <EmptyTitle>{gt`Native Galaxy board not enabled`}</EmptyTitle>
        <EmptyDescription>
          {gt`${{ label }} does not advertise the native Galaxy board capability yet. Enable the native Galaxy authority on that environment or switch environments, then retry.`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button size="sm" variant="default" onClick={onRetry}>
            <RotateCwIcon />
            {gt`Retry`}
          </Button>
          <Button size="sm" variant="outline" onClick={onOpenSettings}>
            <SettingsIcon />
            {gt`Settings`}
          </Button>
        </div>
      </EmptyContent>
    </Empty>
  );
}

export function GalaxyPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const sidebar = useOptionalSidebar();
  const [view, updateView] = useGalaxyViewState();
  const { environments } = useEnvironments();
  const connectedIds = useConnectedEnvironmentIds();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connected = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  const withBoard = connected.filter(environmentSupportsGalaxyBoard);
  const nativeBoards = withBoard.filter(
    (entry) => entry.serverConfig?.environment.capabilities.galaxyNativeBoard === true,
  );
  const environment =
    nativeBoards.find((entry) => entry.environmentId === view.environmentId) ??
    nativeBoards.find((entry) => entry.environmentId === primaryEnvironmentId) ??
    nativeBoards[0] ??
    withBoard.find((entry) => entry.environmentId === view.environmentId) ??
    withBoard.find((entry) => entry.environmentId === primaryEnvironmentId) ??
    withBoard[0] ??
    null;
  const stillLoading = connected.some((entry) => entry.serverConfig === null);
  const narrow = useMediaQuery({ max: COLLAPSE_CHAT_BELOW_PX });
  const chatOpen = view.chatOpen ?? !narrow;
  const sidebarOpen = sidebar ? (sidebar.isMobile ? sidebar.openMobile : sidebar.open) : false;
  const [reloads, setReloads] = useState(0);
  const reload = () => {
    if (environment === null) return;
    setReloads((count) => count + 1);
  };
  const openSettings = () => {
    void navigate({ to: "/settings" });
  };
  const openThreadInChat = (environmentId: EnvironmentId, threadId: string) => {
    updateView({
      chatThreadKey: scopedThreadKey(scopeThreadRef(environmentId, threadId as ThreadId)),
      chatOpen: true,
    });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("galaxy", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Galaxy breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">{GALAXY_VIEW_NAME}</h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {environment !== null && withBoard.length > 1 ? (
            <Select
              value={environment.environmentId}
              onValueChange={(value) => {
                if (value !== null) updateView({ environmentId: value });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-60 sm:max-w-72"
                aria-label={gt({ context: "a T3 Code server to pick" })`Environment`}
              >
                <SelectValue>{environment.label}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {withBoard.map((entry) => (
                  <SelectItem key={entry.environmentId} value={entry.environmentId}>
                    {entry.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt`Reload board`}
                disabled={environment === null}
                onClick={reload}
              >
                <RotateCwIcon />
              </Button>
            }
            label={gt`Reload board`}
            side="bottom"
          />
          {sidebar ? (
            <Button
              size="sm"
              variant={sidebarOpen ? "secondary" : "outline"}
              aria-pressed={sidebarOpen}
              data-galaxy-shell-toggle="threads"
              onClick={sidebar.toggleSidebar}
            >
              <PanelLeftIcon />
              <span className="max-sm:sr-only">{gt`Threads`}</span>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant={chatOpen ? "secondary" : "outline"}
            aria-pressed={chatOpen}
            data-galaxy-shell-toggle="chat"
            onClick={() => updateView({ chatOpen: !chatOpen })}
          >
            <MessagesSquareIcon />
            <span className="max-sm:sr-only">
              {gt({ context: "button that shows or hides the chat sidebar" })`Chat`}
            </span>
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-galaxy-shell-toggle="settings"
            onClick={openSettings}
          >
            <SettingsIcon />
            <span className="max-sm:sr-only">{gt`Settings`}</span>
          </Button>
        </WorkspacePageHeader>
        <div className="relative flex min-h-0 flex-1">
          <div className="min-h-0 min-w-0 flex-1">
            {environment === null ? (
              stillLoading ? (
                <div className="flex size-full items-center justify-center">
                  <Spinner />
                </div>
              ) : (
                <Empty className="size-full">
                  <EmptyHeader>
                    <EmptyTitle>
                      {connected.length === 0
                        ? gt`No environment connected`
                        : gt`No connected environment has a Galaxy board`}
                    </EmptyTitle>
                  </EmptyHeader>
                </Empty>
              )
            ) : environment.serverConfig?.environment.capabilities.galaxyNativeBoard ? (
              <GalaxyNativeBoard
                key={environment.environmentId}
                environmentId={environment.environmentId}
                reloads={reloads}
                onReload={reload}
                onOpenThread={openThreadInChat}
              />
            ) : (
              <NativeBoardUnavailableState
                label={environment.label}
                onRetry={reload}
                onOpenSettings={openSettings}
              />
            )}
          </div>
          {chatOpen ? (
            <GalaxyChatDock overlay={narrow} onClose={() => updateView({ chatOpen: false })} />
          ) : null}
        </div>
      </div>
    </SidebarInset>
  );
}
