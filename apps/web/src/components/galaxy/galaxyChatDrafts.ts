import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { createMemoryStorage, resolveStorage } from "../../lib/storage";

export interface GalaxyDraftImage {
  readonly type: "image";
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly dataUrl: string;
}

export interface GalaxyChatDraft {
  readonly text: string;
  readonly images: ReadonlyArray<GalaxyDraftImage>;
  /** The model picked before the message is sent. */
  readonly selection: ModelSelection | null;
  readonly sending: boolean;
}

const EMPTY: GalaxyChatDraft = { text: "", images: [], selection: null, sending: false };
const MAX_SAVED_DRAFTS = 50;

export const GALAXY_CHAT_DRAFTS_STORAGE_KEY = "swarm-galaxy:chat-drafts:v1";

type Drafts = Readonly<Record<string, GalaxyChatDraft>>;

const isEmpty = (draft: GalaxyChatDraft) =>
  !draft.text && draft.images.length === 0 && draft.selection === null && !draft.sending;

/** Only the text is saved: screenshots can fill the browser's storage on their own. */
const savedText = (drafts: Drafts) =>
  Object.fromEntries(
    Object.entries(drafts)
      .filter(([, draft]) => draft.text)
      .slice(-MAX_SAVED_DRAFTS)
      .map(([key, draft]) => [key, draft.text]),
  );

function restoreText(saved: unknown): Drafts {
  const text = (saved as { text?: unknown } | null)?.text;
  if (!text || typeof text !== "object") return {};
  return Object.fromEntries(
    Object.entries(text)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .map(([key, value]) => [key, { ...EMPTY, text: value }]),
  );
}

/**
 * Unsent Galaxy chat messages, by thread or by the project of a new chat. Chat is drawn again from
 * scratch when it moves between the dock and its own window, which a plugged or unplugged monitor
 * does on its own, so nothing the user typed may live in the chat's components.
 */
export const useGalaxyChatDrafts = create<{ readonly drafts: Drafts }>()(
  persist((): { readonly drafts: Drafts } => ({ drafts: {} }), {
    name: GALAXY_CHAT_DRAFTS_STORAGE_KEY,
    storage: createJSONStorage(() =>
      resolveStorage(typeof window === "undefined" ? createMemoryStorage() : window.localStorage),
    ),
    partialize: ({ drafts }) => ({ text: savedText(drafts) }),
    merge: (saved, current) => ({ ...current, drafts: restoreText(saved) }),
  }),
);

export function updateGalaxyChatDraft(
  key: string,
  change: (draft: GalaxyChatDraft) => Partial<GalaxyChatDraft>,
): void {
  useGalaxyChatDrafts.setState(({ drafts }) => {
    const { [key]: previous = EMPTY, ...others } = drafts;
    const next = { ...previous, ...change(previous) };
    return { drafts: isEmpty(next) ? others : { ...others, [key]: next } };
  });
}

export const useGalaxyChatDraft = (key: string): GalaxyChatDraft =>
  useGalaxyChatDrafts(({ drafts }) => drafts[key] ?? EMPTY);

let caret: { readonly key: string; readonly start: number; readonly end: number } | null = null;

/** Remembers a message box that is closing with the caret in it, for the one that replaces it. */
export function rememberGalaxyCaret(key: string, box: HTMLTextAreaElement): void {
  caret =
    box.ownerDocument.activeElement === box
      ? { key, start: box.selectionStart, end: box.selectionEnd }
      : null;
}

export function restoreGalaxyCaret(key: string, box: HTMLTextAreaElement): void {
  const saved = caret;
  caret = null;
  if (saved?.key !== key) {
    // A reopened draft continues at its end; a new box would otherwise start in front of it.
    box.setSelectionRange(box.value.length, box.value.length);
    return;
  }
  box.focus({ preventScroll: true });
  box.setSelectionRange(saved.start, saved.end);
}
