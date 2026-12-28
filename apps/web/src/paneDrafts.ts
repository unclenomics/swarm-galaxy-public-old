import type { ScopedThreadRef } from "@t3tools/contracts/environment";

/**
 * The unsent chats open side by side, by draft id. Several of one project can be open at once, so
 * an open one is neither reused for the next new chat nor dropped while it is still empty.
 */
let open: ReadonlySet<string> = new Set();
/** Drafts whose message is on its way to several models, which gets it back when one fails. */
const sending = new Set<string>();

type StartedHandler = (
  draftId: string,
  started: ReadonlyArray<ScopedThreadRef>,
  /** Some of the models did not start, so the draft still has the message for them. */
  keepDraft: boolean,
) => void;
let showStarted: StartedHandler | null = null;

export function setPaneDrafts(draftIds: ReadonlyArray<string>): void {
  open = new Set(draftIds);
}

export const isPaneDraft = (draftId: string) => open.has(draftId);

export const isSendingDraft = (draftId: string) => sending.has(draftId);

export function setSendingDraft(draftId: string, isSending: boolean): void {
  if (isSending) sending.add(draftId);
  else sending.delete(draftId);
}

export function onPaneDraftStarted(handler: StartedHandler): () => void {
  showStarted = handler;
  return () => {
    if (showStarted === handler) showStarted = null;
  };
}

/** Shows the chats one message started where its draft is open. False when it is not in a pane. */
export function showStartedFromPaneDraft(
  draftId: string,
  started: ReadonlyArray<ScopedThreadRef>,
  keepDraft: boolean,
): boolean {
  if (showStarted === null || !isPaneDraft(draftId)) return false;
  showStarted(draftId, started, keepDraft);
  return true;
}
