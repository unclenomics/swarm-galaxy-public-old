import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, XIcon } from "lucide-react";
import { type ReactNode, useId } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { useNowMinute } from "../../hooks/useNowMinute";
import { formatProviderDriverKindLabel } from "../../providerModels";
import { useQuietThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { environmentPresentations, hasMcpFailuresAtom } from "../../state/presentation";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { SidebarHostPressureWarning } from "../sidebar/SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "../sidebar/SidebarProviderUpdatePill";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "../sidebar/SidebarUpdatePill";
import { Button } from "../ui/button";
import { SidebarMenu } from "../ui/sidebar";
import { finishedUnreadChats } from "./needsYou.logic";
import { providerSignInsAtom } from "./needsYouState";

function Notice({
  children,
  action,
  onAction,
}: {
  readonly children: string;
  readonly action: string;
  readonly onAction: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-3 py-1.5">
      <span className="min-w-0 flex-1 wrap-anywhere" dir="auto">
        {children}
      </span>
      <Button size="xs" variant="outline" onClick={onAction}>
        {action}
      </Button>
    </div>
  );
}

/**
 * A notice of the hidden sidebar. It is only an icon there, so it gets its words here, and the row
 * shows once the icon does.
 */
function IconNotice({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="hidden items-center gap-2 px-3 py-1 has-[[data-host-pressure]]:flex has-[[data-sidebar-update]]:flex">
      <span className="min-w-0 flex-1">{label}</span>
      <SidebarMenu className="w-auto max-w-40 flex-row">{children}</SidebarMenu>
    </div>
  );
}

/** Things worth knowing that ask nothing. They never count. */
export function NeedsYouNotices() {
  const gt = useGT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const toolFails = useAtomValue(hasMcpFailuresAtom);
  const providers = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const signInCards = useAtomValue(providerSignInsAtom);
  const reconnect = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  return (
    <div
      role="group"
      aria-label={gt`Notices`}
      data-needs-you-notices=""
      className="border-b border-(--line-default) py-1 text-xs"
    >
      {environments.map(({ environmentId, label, connection }) =>
        connection.phase === "error" || connection.phase === "offline" ? (
          <Notice
            key={environmentId}
            action={gt`Reconnect`}
            onAction={() => void reconnect(environmentId)}
          >
            {gt`${{ computer: label }} is not connected.`}
          </Notice>
        ) : (
          (providers.get(environmentId) ?? [])
            .filter(
              (provider) =>
                provider.enabled &&
                provider.installed &&
                provider.auth.status === "unauthenticated" &&
                provider.auth.action === undefined &&
                !signInCards.some(
                  (card) =>
                    card.environmentId === environmentId && card.instanceId === provider.instanceId,
                ),
            )
            .map((provider) => (
              <Notice
                key={`${environmentId}:${provider.instanceId}`}
                action={gt`Sign in`}
                onAction={() => void navigate({ to: "/settings/providers" })}
              >
                {gt`${{ agent: provider.displayName?.trim() || formatProviderDriverKindLabel(provider.driver) }} is signed out on ${{ computer: label }}.`}
              </Notice>
            ))
        ),
      )}
      {toolFails ? (
        <Notice
          action={gt`Open settings`}
          onAction={() => void navigate({ to: "/settings/tools" })}
        >
          {gt`A connected tool does not connect.`}
        </Notice>
      ) : null}
      <IconNotice label={gt`A computer is short of memory, disk or time.`}>
        <SidebarHostPressureWarning />
      </IconNotice>
      <IconNotice label={gt`Updates for this app`}>
        <SidebarUpdatePill />
      </IconNotice>
      <div className="grid gap-1 px-2 empty:hidden">
        <SidebarProviderUpdatePill />
        <SidebarUpdateArchitectureWarning />
      </div>
    </div>
  );
}

/** Chats that ended since the user last looked. They never count. */
export function FinishedChats({
  waiting,
  onOpenChat,
}: {
  readonly waiting: ReadonlySet<string>;
  readonly onOpenChat: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const headingId = useId();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const visits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const threads = useQuietThreadShells().map((thread) => {
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      visits[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
    );
    return lastVisitedAt === thread.lastVisitedAt
      ? thread
      : { ...thread, lastVisitedAt: lastVisitedAt ?? null };
  });
  const delegatedUnderParent = useAtomValue(environmentThreadShells.delegatedUnderParentAtom);
  const finished = finishedUnreadChats({ threads, delegatedUnderParent, waiting, nowMs });
  if (finished.length === 0) return null;
  return (
    <section aria-labelledby={headingId} data-needs-you-finished="">
      <h3
        id={headingId}
        className="border-b border-(--line-default) px-3 py-1.5 text-xs font-bold tracking-wide text-(--ink-muted) uppercase"
      >
        {gt`Finished, not read yet`}
      </h3>
      <ul>
        {finished.map((chat) => (
          <li key={chat.key}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2 border-b border-(--line-default) px-3 py-2 text-start text-sm hover:bg-(--bg-surface-2) focus-visible:ring-1 focus-visible:ring-(--accent-65) focus-visible:outline-none focus-visible:ring-inset"
              onClick={() => onOpenChat(chat.ref)}
            >
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {chat.title.trim() || gt`Untitled chat`}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {formatRelativeTimeLabel(new Date(chat.endedAt).toISOString(), m, nowMs)}
              </span>
              {chat.failed ? (
                <span className="flex shrink-0 items-center gap-1 text-xs font-bold text-(--alarm-70)">
                  <XIcon className="size-3.5" aria-hidden="true" />
                  {gt({ context: "a chat whose work failed" })`Failed`}
                </span>
              ) : (
                <span className="flex shrink-0 items-center gap-1 text-xs font-bold text-(--good-70)">
                  <CheckIcon className="size-3.5" aria-hidden="true" />
                  {gt({ context: "a chat whose work is finished" })`Done`}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
