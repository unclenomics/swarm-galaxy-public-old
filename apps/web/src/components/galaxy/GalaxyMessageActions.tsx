import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, LinkIcon } from "lucide-react";
import { use, useRef } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { captureAssistantMessageOpening } from "../../lib/assistantTextSelection";
import {
  ANCHORED_COPY_TOAST_TIMEOUT_MS,
  showAnchoredCopyErrorToast,
} from "../ui/anchoredCopyToast";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { GalaxyPaneContext } from "./galaxyPaneContext";
import { GalaxySendTo } from "./GalaxySendTo";

/** Copies a link that shows the start of one message and goes to it. */
function CopyMessageLink({
  threadRef,
  messageId,
  text,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: MessageId;
  readonly text: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const ref = useRef<HTMLButtonElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    onError: (error: Error) => showAnchoredCopyErrorToast(ref, error, m),
    timeout: ANCHORED_COPY_TOAST_TIMEOUT_MS,
  });
  const copy = (view: Document) => {
    const source =
      [...view.querySelectorAll<HTMLElement>("[data-message-link-source]")].find(
        (element) =>
          element.dataset.messageLinkSource === messageId &&
          element.dataset.messageLinkThread === threadRef.threadId,
      ) ?? null;
    const opening = captureAssistantMessageOpening(source, text);
    if (opening === null) return;
    copyToClipboard(
      serializeAssistantCitation({ version: 1, ...threadRef, messageId, ...opening }),
    );
  };
  const label = isCopied ? gt`Copied` : gt`Copy link to this message`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          ref={ref}
          type="button"
          size="xs"
          variant="ghost-muted"
          aria-label={label}
          onClick={(event) => copy(event.currentTarget.ownerDocument)}
          data-galaxy-copy-message-link=""
        />
      }
      label={label}
    >
      {isCopied ? <CheckIcon className="size-3 text-primary" /> : <LinkIcon className="size-3" />}
    </SharedTooltipTrigger>
  );
}

/** What a message in a pane can do with other chats: a link to it, and sending it to one. */
export function GalaxyMessageActions({
  threadRef,
  messageId,
  text,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly messageId: MessageId;
  readonly text: string;
}) {
  if (!use(GalaxyPaneContext) || text.trim() === "") return null;
  return (
    <>
      {threadRef === null ? null : (
        <CopyMessageLink threadRef={threadRef} messageId={messageId} text={text} />
      )}
      <GalaxySendTo from={threadRef} text={text} />
    </>
  );
}
