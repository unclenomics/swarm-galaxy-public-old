import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  filterSearchableThreads,
  threadTitleMatchesQuery,
} from "@t3tools/client-runtime/state/thread-search";
import { sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { ForwardIcon } from "lucide-react";
import { type ReactElement, use, useState } from "react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { readThreadShell, useVisibleThreadShells } from "../../state/entities";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { shownChatTitle } from "./GalaxyChatList.logic";
import { GalaxyChatStatus } from "./GalaxyChatStatus";
import { GalaxyPaneContext } from "./galaxyPaneContext";
import { targetKey } from "./galaxyPaneGroup";
import { useGalaxyPaneStore } from "./galaxyPaneStore";
import { everyPane } from "./galaxyPaneWindows";
import { putFileInChat, putTextInChat } from "./putInChat";
import { useGalaxyTicketLinks } from "./galaxyTicketLinks";
import { useOpenChatBeside } from "./useOpenChatBeside";

/** Shown at once. Typing part of a name finds the others. */
const LISTED_CHATS = 40;

const refOf = (thread: EnvironmentThreadShell) => scopeThreadRef(thread.environmentId, thread.id);

function ChatPicker({
  from,
  onPick,
}: {
  readonly from: ScopedThreadRef | null;
  readonly onPick: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const names = useGalaxyTicketLinks((state) => state.names);
  const threads = useVisibleThreadShells(true);
  const open = everyPane(useGalaxyPaneStore()).map((pane) => targetKey(pane.target));
  const fromKey = from === null ? null : scopedThreadKey(from);
  const rank = (thread: EnvironmentThreadShell) => {
    const index = open.indexOf(scopedThreadKey(refOf(thread)));
    return index === -1 ? open.length : index;
  };
  const listed = sortThreads(filterSearchableThreads(threads), "updated_at")
    .filter((thread) => scopedThreadKey(refOf(thread)) !== fromKey)
    .map((thread) => ({ thread, title: shownChatTitle(thread.title, names) }))
    .filter(
      ({ thread, title }) =>
        query.trim() === "" ||
        threadTitleMatchesQuery(title, query) ||
        threadTitleMatchesQuery(thread.title, query),
    )
    // The chats on screen first, in their order.
    .toSorted((a, b) => rank(a.thread) - rank(b.thread))
    .slice(0, LISTED_CHATS);
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <Input
        size="sm"
        type="search"
        value={query}
        placeholder={gt`Find a chat`}
        aria-label={gt`Find a chat`}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || !listed[0]) return;
          event.preventDefault();
          onPick(refOf(listed[0].thread));
        }}
      />
      <ul className="-mx-1 max-h-72 overflow-y-auto" aria-label={gt`Chats`}>
        {listed.map(({ thread, title }) => (
          <li key={scopedThreadKey(refOf(thread))}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              onClick={() => onPick(refOf(thread))}
            >
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {title}
              </span>
              <GalaxyChatStatus threadRef={refOf(thread)} className="shrink-0 text-xs" />
            </button>
          </li>
        ))}
      </ul>
      {listed.length === 0 ? (
        <p className="px-1 text-xs text-muted-foreground">{gt`No chat has that name.`}</p>
      ) : null}
    </div>
  );
}

/**
 * Puts a message, a result or a picture in another chat's message box and shows that chat. The
 * user reads it there and sends it.
 */
export function GalaxySendTo({
  from,
  text,
  readFile,
  disabled = false,
  trigger,
  onSent,
}: {
  /** The chat it is from. */
  readonly from: ScopedThreadRef | null;
  readonly text?: string;
  readonly readFile?: () => Promise<File>;
  readonly disabled?: boolean;
  /** The button, when the one messages have does not fit. */
  readonly trigger?: ReactElement;
  readonly onSent?: () => void;
}) {
  const gt = useGT();
  const inPane = use(GalaxyPaneContext);
  const view = useOwnerWindow();
  const openChatBeside = useOpenChatBeside();
  const [open, setOpen] = useState(false);
  if (!inPane) return null;
  const label = gt`Send to another chat`;

  const send = async (threadRef: ScopedThreadRef) => {
    setOpen(false);
    const title = from === null ? null : readThreadShell(from)?.title.trim();
    const outcome =
      readFile !== undefined
        ? await putFileInChat(threadRef, readFile)
        : putTextInChat({
            threadRef,
            text: text ?? "",
            heading: title ? gt`From the chat “${{ title }}”:` : gt`From another chat:`,
            fileName: "message.md",
          });
    if (outcome !== "added") {
      toastManager.add({
        type: "error",
        title: gt`Could not add it to that chat`,
        description:
          outcome === "full"
            ? gt`Its unsent message has no room for another file.`
            : gt`The file could not be read. Try again.`,
      });
      return;
    }
    onSent?.();
    openChatBeside(threadRef, view.document.querySelector("[data-galaxy-chat-dock]"));
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        label={label}
        render={
          <PopoverTrigger
            disabled={disabled}
            aria-label={label}
            data-galaxy-send-to=""
            render={trigger ?? <Button type="button" size="xs" variant="ghost-muted" />}
          />
        }
      >
        <ForwardIcon className={trigger ? undefined : "size-3"} aria-hidden="true" />
      </SharedTooltipTrigger>
      <PopoverPopup align="start" width="md" padding="compact">
        <PopoverTitle className="mb-2">{label}</PopoverTitle>
        <ChatPicker from={from} onPick={(threadRef) => void send(threadRef)} />
      </PopoverPopup>
    </Popover>
  );
}
