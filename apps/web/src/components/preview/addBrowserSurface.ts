import {
  mapAtomCommandResult,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";

import type { BrowserSettingsReadError, OpenPreviewMutation } from "~/browser/openFileInPreview";
import { selectThreadRightPanelState, startPanelOpen, useRightPanelStore } from "~/rightPanelStore";

import { openPreviewSession } from "./openPreviewSession";

// A server tab can mount with its address field disabled until control arrives.
const addressFocus = new WeakMap<
  Document,
  { trigger: Element; ref: ScopedThreadRef; tabId: string }
>();

export function focusNewBrowserAddress(
  input: HTMLInputElement,
  ref: ScopedThreadRef,
  tabId: string,
) {
  const doc = input.ownerDocument;
  const request = addressFocus.get(doc);
  if (
    !request ||
    request.tabId !== tabId ||
    request.ref.threadId !== ref.threadId ||
    request.ref.environmentId !== ref.environmentId
  )
    return;
  addressFocus.delete(doc);
  if (doc.activeElement === request.trigger) input.focus();
}

export async function addBrowserSurface<E>(input: {
  readonly threadRef: ScopedThreadRef;
  readonly openPreview: OpenPreviewMutation<E>;
  readonly focusFrom?: Element | null;
  readonly profileId?: string | undefined;
  readonly duplicateFrom?: PreviewSessionSnapshot;
}): Promise<AtomCommandResult<void, E | BrowserSettingsReadError>> {
  const source = input.duplicateFrom;
  const openPanel = startPanelOpen();
  const result = await openPreviewSession({
    openPreview: input.openPreview,
    threadRef: input.threadRef,
    ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
    ...(source === undefined
      ? {}
      : {
          ...(source.navStatus._tag === "Idle" ? {} : { url: source.navStatus.url }),
          ...(source.profileId === undefined ? {} : { profileId: source.profileId }),
          ...(source.viewport === undefined ? {} : { viewport: source.viewport }),
          ...(source.zoomFactor === undefined ? {} : { zoomFactor: source.zoomFactor }),
          ...(source.colorScheme === undefined ? {} : { colorScheme: source.colorScheme }),
          runtime: source.runtime ?? "desktop",
        }),
  });
  return mapAtomCommandResult(result, (snapshot) => {
    if (input.focusFrom) {
      addressFocus.set(input.focusFrom.ownerDocument, {
        trigger: input.focusFrom,
        ref: input.threadRef,
        tabId: snapshot.tabId,
      });
    }
    openPanel(() => useRightPanelStore.getState().openBrowser(input.threadRef, snapshot.tabId));
    if (source) {
      const panels = useRightPanelStore.getState();
      const { surfaces } = selectThreadRightPanelState(panels.byThreadKey, input.threadRef);
      const sourceIndex = surfaces.findIndex(
        (surface) => surface.kind === "preview" && surface.resourceId === source.tabId,
      );
      const duplicate = surfaces.find(
        (surface) => surface.kind === "preview" && surface.resourceId === snapshot.tabId,
      );
      if (sourceIndex >= 0 && duplicate) {
        panels.moveSurface(input.threadRef, duplicate.id, sourceIndex + 1);
      }
    }
  });
}
