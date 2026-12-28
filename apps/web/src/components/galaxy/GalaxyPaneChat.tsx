import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import type { ComponentProps } from "react";

import { linkedThreadSurface } from "../../linkedThreadSurface";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentLabel } from "../../state/environments";
import { useLinkedThreadOpen, useLinkedThreadView } from "../../state/linkedThreadView";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { ThreadRouteView } from "../ThreadRouteView";
import { LinkedThread } from "../chat/LinkedThreadPane";
import { type LinkedChat, useGalaxyLinkedChats } from "./galaxyLinkedChats";
import { GalaxyPaneContext } from "./galaxyPaneContext";
import { useShownChatTitle } from "./galaxyTicketLinks";

function useLinkedChat(threadRef: ScopedThreadRef | null): LinkedChat | null {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useGalaxyLinkedChats((state) => (key === null ? null : (state.byKey.get(key) ?? null)));
}

function useLinkedChatSurface(threadRef: ScopedThreadRef, chat: LinkedChat) {
  const gt = useGT();
  const ownLabel = useEnvironmentLabel(threadRef.environmentId);
  const linkedLabel = useLinkedEnvironments(chat.viaEnvironmentId, threadRef.environmentId).get(
    threadRef.environmentId,
  );
  return linkedThreadSurface({
    viaEnvironmentId: chat.viaEnvironmentId,
    ...threadRef,
    label: ownLabel ?? linkedLabel ?? gt`a linked computer`,
    title: chat.title,
  });
}

function LinkedChatPane({
  threadRef,
  chat,
  covered,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly chat: LinkedChat;
  readonly covered: boolean;
}) {
  const surface = useLinkedChatSurface(threadRef, chat);
  const connect = useGalaxyLinkedChats((state) => state.connect.has(scopedThreadKey(threadRef)));
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-galaxy-linked-chat="">
      <LinkedThread
        key={surface.id}
        panelRef={null}
        surface={surface}
        visible={!covered}
        autoConnect={connect}
      />
    </div>
  );
}

/** Reads the chat through the other computer only when this app is not connected to its own. */
function GalaxyServerChat({
  threadRef,
  chat,
  ...props
}: ComponentProps<typeof ThreadRouteView> & {
  readonly threadRef: ScopedThreadRef;
  readonly chat: LinkedChat;
}) {
  const mode = useLinkedThreadOpen(chat.viaEnvironmentId, threadRef.environmentId);
  return mode === "linked" ? (
    <LinkedChatPane threadRef={threadRef} chat={chat} covered={props.background === true} />
  ) : (
    <ThreadRouteView {...props} />
  );
}

/** The chat of a pane: T3's own, or read-only while its computer is only linked. */
export function GalaxyPaneChat(props: ComponentProps<typeof ThreadRouteView>) {
  const threadRef = props.target.kind === "server" ? props.target.threadRef : null;
  const chat = useLinkedChat(threadRef);
  return (
    <GalaxyPaneContext value>
      {threadRef !== null && chat !== null ? (
        <GalaxyServerChat {...props} threadRef={threadRef} chat={chat} />
      ) : (
        <ThreadRouteView {...props} />
      )}
    </GalaxyPaneContext>
  );
}

function LinkedPaneTitle({
  threadRef,
  chat,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly chat: LinkedChat;
}) {
  const gt = useGT();
  const surface = useLinkedChatSurface(threadRef, chat);
  // The pane below reads the chat; this only takes the name from what it read last.
  const { view } = useLinkedThreadView(null, surface, false);
  const title = view?.thread.projection?.thread.title.trim() || chat.title?.trim();
  return title || gt`Chat on ${{ computer: surface.label }}`;
}

/** A pane's name. A chat this app is not connected to is named by what was read of it. */
export function GalaxyPaneTitle({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const thread = useQuietThreadShell(threadRef);
  const chat = useLinkedChat(threadRef);
  const title = useShownChatTitle(thread?.title.trim() ?? "");
  if (threadRef === null) return gt`New chat`;
  if (thread === null && chat !== null)
    return <LinkedPaneTitle threadRef={threadRef} chat={chat} />;
  return title || gt`Untitled chat`;
}
