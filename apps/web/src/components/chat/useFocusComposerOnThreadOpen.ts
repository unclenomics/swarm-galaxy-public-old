import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useRef } from "react";

import { isInPrivateForm } from "../../lib/privateTyping";
import { restoreFocusOnThreadEnter } from "../../lib/terminalFocus";
import { canReturnFocusTo, requestWorkspaceFocus } from "../../lib/workspaceFocus";

/** Restores thread focus as soon as the composer mounts. */
export function useFocusComposerOnThreadOpen(
  threadRef: ScopedThreadRef | null,
  root: HTMLElement | null,
  enabled: boolean,
  terminalOpen: boolean,
  focusComposer: () => void,
) {
  const shownThreadKey = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores DOM focus on thread entry and after the drawer opens or closes
  useEffect(() => {
    const threadKey = threadRef && scopedThreadKey(threadRef);
    const sameThread = threadKey === shownThreadKey.current;
    shownThreadKey.current = threadKey;
    if (!threadRef || !enabled || !root) return;
    return restoreFocusOnThreadEnter(threadRef, {
      root,
      focusComposer: (sideChatId) => {
        // Keep focus on a sidebar rename input or the draft project picker trigger.
        const active = root.ownerDocument.activeElement;
        if (active?.matches("[data-sidebar-row] input, [data-draft-project-trigger]")) return;
        // The rest of a password belongs in its field, wherever that is on the page.
        if (isInPrivateForm(active) || active?.matches('input[type="password"]')) return;
        // Of chats side by side, one is entered by going to a field in it. What is typed next
        // belongs there. A field that outlives a switch of chats is no such field.
        if (
          sameThread &&
          active &&
          root.contains(active) &&
          active.matches("input, textarea:not(.xterm-helper-textarea)") &&
          !active.closest("[inert]")
        ) {
          return;
        }
        // Thread pop-outs leave conversation tabs in the main window.
        if (sideChatId && root.ownerDocument === document) {
          if (window.matchMedia("(pointer: coarse)").matches) return;
          const selector = `[data-side-chat-pane="${CSS.escape(sideChatId)}"] [data-workspace-area="composer"] [contenteditable="true"]`;
          const editor = document.querySelector<HTMLElement>(selector);
          if (editor && canReturnFocusTo(editor)) {
            editor.focus({ preventScroll: true });
            if (document.activeElement === editor) return;
          }
          requestWorkspaceFocus({ area: "panel", selector });
          return;
        }
        focusComposer();
      },
    });
  }, [
    threadRef,
    root,
    enabled,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Drawer visibility changes also restore focus after explicit open/close actions.
    terminalOpen,
    focusComposer,
  ]);
}
