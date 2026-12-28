import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";

import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { newDraftId } from "../../lib/utils";

const OLD_VIEW_KEY = "swarm-galaxy:view";
const OLD_DRAFTS_KEY = "swarm-galaxy:chat-drafts:v1";

function readRecord(key: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The one chat that versions before the panes had open. */
export function readOldOpenChat(): ScopedThreadRef | null {
  const key = readRecord(OLD_VIEW_KEY)?.chatThreadKey;
  return typeof key === "string" ? parseScopedThreadKey(key) : null;
}

/** A chat that was not started yet was saved under its project. */
function readProjectKey(key: string): ScopedProjectRef | null {
  try {
    const [environmentId, projectId] = JSON.parse(key) as unknown[];
    return typeof environmentId === "string" && typeof projectId === "string"
      ? { environmentId: EnvironmentId.make(environmentId), projectId: ProjectId.make(projectId) }
      : null;
  } catch {
    return null;
  }
}

function targetOf(key: string): ComposerThreadTarget | null {
  const projectRef = readProjectKey(key);
  if (projectRef === null) return parseScopedThreadKey(key);
  const drafts = useComposerDraftStore.getState();
  const open = drafts.getDraftSessionByProjectRef(projectRef);
  if (open !== null) return open.draftId;
  const draftId = newDraftId();
  drafts.setProjectDraftThreadId(projectRef, draftId);
  return draftId;
}

/** Moves text that was typed but not sent in the old small chat to T3's message box. */
export function moveOldUnsentText(): void {
  const saved = readRecord(OLD_DRAFTS_KEY);
  const text = (saved?.state as { readonly text?: unknown } | undefined)?.text;
  if (text === null || typeof text !== "object") return;
  for (const [key, value] of Object.entries(text)) {
    const target = targetOf(key);
    if (target === null || typeof value !== "string") continue;
    const drafts = useComposerDraftStore.getState();
    const typed = drafts.getComposerDraft(target)?.prompt.trim() ?? "";
    drafts.setPrompt(target, typed ? `${typed}\n\n${value}` : value);
  }
  localStorage.removeItem(OLD_DRAFTS_KEY);
}
