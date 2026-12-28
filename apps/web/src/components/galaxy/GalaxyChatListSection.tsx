import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { ChatListSectionId } from "./GalaxyChatList.logic";
import { CHAT_DROP_ATTRIBUTE } from "./GalaxyChatListDrag";

export function useChatSectionNames(): Readonly<Record<ChatListSectionId, string>> {
  const gt = useGT();
  return {
    drafts: gt`Drafts`,
    pinned: gt`Pinned`,
    active: gt({ context: "section of the chat list: current chats" })`Active`,
    working: gt({ context: "section of the chat list: chats at work now" })`Working`,
    snoozed: gt`Snoozed`,
    settled: gt`Settled`,
    archived: gt`Archived`,
  };
}

/** A section of the list: its name, how many chats it holds, and the chats while it is open. */
export function GalaxyChatListSection({
  id,
  name,
  count,
  open,
  dropInto,
  action,
  onToggle,
  children,
}: {
  readonly id: ChatListSectionId;
  readonly name: string;
  /** Null while the number is not known yet. */
  readonly count: number | null;
  readonly open: boolean;
  /** A chat let go now lands in this section. */
  readonly dropInto: boolean;
  readonly action?: ReactNode;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label={name}
      data-galaxy-chat-section={id}
      data-chat-drop-edge={dropInto ? "into" : undefined}
      // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
      className="galaxy-chat-section"
    >
      <div
        // oxlint-disable-next-line shadcn/no-unknown-classes -- styled in ./GalaxyChatList.css
        className="galaxy-chat-section-head"
        {...{ [CHAT_DROP_ATTRIBUTE]: `section:${id}` }}
      >
        <button type="button" aria-expanded={open} onClick={onToggle}>
          <span className="truncate">{name}</span>
          {count === null ? null : <span data-chat-section-count="">{count}</span>}
          <span data-chat-section-rule="" aria-hidden />
        </button>
        {action}
        <ChevronDownIcon data-chat-section-chevron="" aria-hidden />
      </div>
      {children}
    </section>
  );
}
