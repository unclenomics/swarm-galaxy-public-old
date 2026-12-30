import {
  createBrowserTabLinks,
  findBrowserTab,
  type BrowserTabTarget,
} from "@t3tools/client-runtime/preview/tab-links";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { createContext, use } from "react";
import { toastManager } from "../ui/toast";
import { canOpenLinksInApp } from "~/browser/browserLinkTarget";
import { randomUUID } from "~/lib/utils";
import { readActivePreviewSessions, readThreadPreviewState } from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

export const GalaxyBrowserLinks = createContext<{
  copy: (ref: ScopedThreadRef, tabId: string) => string | null;
  focus: (href: string, environmentId: string | null | undefined) => boolean;
} | null>(null);

export function useFocusBrowserTab() {
  const links = use(GalaxyBrowserLinks);
  const gt = useGT();
  return (href: string, environmentId: string | null | undefined) => {
    if (!links?.focus(href, environmentId)) {
      toastManager.add({ type: "error", title: gt`Browser tab unavailable in this workspace` });
    }
  };
}

function surfaceFor({ ref, tabId, profileId, serverEpoch }: BrowserTabTarget) {
  if (!canOpenLinksInApp(ref)) return null;
  const state = readThreadPreviewState(ref);
  const snapshot = state.sessions[tabId];
  if (
    !snapshot ||
    snapshot.threadId !== ref.threadId ||
    snapshot.profileId !== profileId ||
    state.serverEpoch !== serverEpoch ||
    state.closingTabIds.has(tabId) ||
    state.suppressedTabIds.has(tabId)
  )
    return null;
  return selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces.find(
    (surface) => surface.kind === "preview" && surface.resourceId === tabId,
  );
}

export function createGalaxyBrowserLinks() {
  const links = createBrowserTabLinks(randomUUID, (target) => Boolean(surfaceFor(target)));
  return {
    copy(ref: ScopedThreadRef, tabId: string) {
      const state = readThreadPreviewState(ref);
      const target = {
        ref,
        tabId,
        profileId: state.sessions[tabId]?.profileId,
        serverEpoch: state.serverEpoch,
      };
      return surfaceFor(target) ? (state.sessions[tabId]?.tabLink ?? links.link(target)) : null;
    },
    focus(
      href: string,
      environmentId: string | null | undefined,
      reveal: (ref: ScopedThreadRef) => boolean,
    ) {
      if (!environmentId) return false;
      const target =
        links.resolve(href, environmentId) ??
        findBrowserTab(href, environmentId, readActivePreviewSessions());
      if (!target) return false;
      const surface = surfaceFor(target);
      if (!surface || !reveal(target.ref)) return false;
      useRightPanelStore.getState().activateSurface(target.ref, surface.id);
      return true;
    },
  };
}
