import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { pastedTextDisposition } from "@t3tools/client-runtime/text-paste";

import {
  type ComposerImageAttachment,
  type PersistedComposerImageAttachment,
  composerTargetKey,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { prepareImageForAttachment, readFileAsDataUrl } from "../../lib/imageCompression";
import { randomUUID } from "../../lib/utils";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  normalizeComposerImageFileMimeType,
  readComposerImageBytes,
} from "../chat/composerAttachmentFiles";
import { pendingDraftWork } from "../chat/pendingDraftWork";

export type SendToOutcome = "added" | "full" | "unreadable";

/**
 * Puts text at the end of another chat's unsent message. A text that T3 would attach when pasted
 * is attached here too.
 */
export function putTextInChat(input: {
  readonly threadRef: ScopedThreadRef;
  readonly text: string;
  /** Says where the text is from, above it. */
  readonly heading: string;
  readonly fileName: string;
}): SendToOutcome {
  const { threadRef, heading, fileName } = input;
  const store = useComposerDraftStore.getState();
  const text = input.text.trim();
  const append = (block: string) => {
    const written = store.getComposerDraft(threadRef)?.prompt.trimEnd() ?? "";
    store.setPrompt(threadRef, written === "" ? block : `${written}\n\n${block}`);
  };
  const written = store.getComposerDraft(threadRef)?.prompt.length ?? 0;
  const block = `${heading}\n\n${text}\n`;
  const placement = pastedTextDisposition({
    text,
    canAttach: true,
    wouldExceedInputLimit: written + block.length + 2 > PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  });
  if (placement === "inline") {
    append(block);
    return "added";
  }
  const file = new File([text], fileName, { type: "text/markdown" });
  return addFile(threadRef, file) ? "added" : "full";
}

function addFile(threadRef: ScopedThreadRef, file: File): boolean {
  const { addedIds } = useComposerDraftStore.getState().addFiles(
    threadRef,
    [
      {
        type: "file",
        id: randomUUID(),
        name: file.name,
        mimeType: composerFileAttachmentMimeType(file),
        sizeBytes: file.size,
        file,
      },
    ],
    { allowDuplicates: true },
  );
  return addedIds.length > 0;
}

/** Attaches a picture or another file to another chat's unsent message. */
export async function putFileInChat(
  threadRef: ScopedThreadRef,
  readFile: () => Promise<File>,
): Promise<SendToOutcome> {
  const draftKey = composerTargetKey(threadRef);
  // Holds the message back from being sent without the picture.
  pendingDraftWork.begin(draftKey);
  const put = async (): Promise<SendToOutcome> => {
    const file = await readFile();
    if (classifyComposerAttachmentFile(file) !== "image")
      return addFile(threadRef, file) ? "added" : "full";
    const prepared = await prepareImageForAttachment(
      normalizeComposerImageFileMimeType(file),
      PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
    );
    if (!prepared.ok) return "unreadable";
    await readComposerImageBytes(prepared.file);
    const dataUrl = await readFileAsDataUrl(prepared.file);
    const image: ComposerImageAttachment = {
      type: "image",
      id: randomUUID(),
      name: prepared.file.name,
      mimeType: prepared.file.type,
      sizeBytes: prepared.file.size,
      previewUrl: dataUrl,
      file: prepared.file,
    };
    const store = useComposerDraftStore.getState();
    if (store.addImages(threadRef, [image], { allowDuplicates: true }).length === 0) return "full";
    const { previewUrl: _previewUrl, file: _file, type: _type, ...saved } = image;
    const persisted: PersistedComposerImageAttachment = { ...saved, dataUrl };
    await store.appendPersistedAttachments(threadRef, [image], [persisted]);
    return "added";
  };
  return put()
    .catch((): SendToOutcome => "unreadable")
    .finally(() => pendingDraftWork.end(draftKey));
}
