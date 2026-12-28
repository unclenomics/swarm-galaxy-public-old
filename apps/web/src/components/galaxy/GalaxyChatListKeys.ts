import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type RefObject, useEffect } from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { undoLatestThreadAction } from "../../hooks/showThreadUndoNotice";
import { useStableCallback } from "../../hooks/useStableCallback";
import { threadJumpCommandForIndex } from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
import { isElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import { type CommandHandlers, registerCommands } from "../../shortcuts/dispatcher";
import { resolveAdjacentThreadId, threadShortcutContext } from "../Sidebar.logic";

const JUMP_COUNT = 9;

/** Next and previous chat, jump to a chat, copy its link, and undo, on T3's own shortcuts. */
export function useChatListKeys(input: {
  readonly rootRef: RefObject<HTMLElement | null>;
  /** Every row in order, drafts first. */
  readonly rowKeys: ReadonlyArray<string>;
  readonly activeRowKey: string | null;
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly onOpenRow: (key: string) => void;
  readonly onCopyLink: (threadRef: ScopedThreadRef) => void;
}) {
  const host = useOwnerWindow();
  const { rootRef } = input;
  const openRow = useStableCallback((event: KeyboardEvent, key: string | null | undefined) => {
    if (!key || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) return false;
    event.preventDefault();
    event.stopPropagation();
    input.onOpenRow(key);
    return true;
  });
  const step = useStableCallback((event: KeyboardEvent, direction: "previous" | "next") =>
    openRow(
      event,
      resolveAdjacentThreadId({
        threadIds: input.rowKeys,
        currentThreadId: input.activeRowKey,
        direction,
      }),
    ),
  );
  const jump = useStableCallback((event: KeyboardEvent, index: number) =>
    openRow(event, input.rowKeys[index]),
  );
  const copyFocused = useStableCallback((event: KeyboardEvent) => {
    const row = isElementOfAnyWindow(event.target)
      ? event.target.closest<HTMLElement>("[data-galaxy-chat]")
      : null;
    const threadRef = parseScopedThreadKey(row?.dataset.galaxyChat ?? "");
    if (threadRef === null) return false;
    event.preventDefault();
    event.stopPropagation();
    input.onCopyLink(threadRef);
    return true;
  });
  const context = useStableCallback(() => threadShortcutContext(input.activeThreadRef));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the chat shortcuts of the window this list is in
  useEffect(() => {
    const jumps: CommandHandlers = {};
    for (let index = 0; index < JUMP_COUNT; index++) {
      const command = threadJumpCommandForIndex(index);
      if (command) jumps[command] = (event) => jump(event, index);
    }
    const disposers = [
      // Ahead of a focused message box or terminal, which would take the keys for itself.
      registerCommands(
        {
          "thread.next": (event) => step(event, "next"),
          "thread.previous": (event) => step(event, "previous"),
        },
        { view: host, capture: true, context },
      ),
      registerCommands(jumps, { view: host, context }),
      // The open chat has the same shortcut for itself. A row in this list goes first.
      registerCommands(
        { "thread.copyReference": copyFocused },
        {
          view: host,
          capture: true,
          when: (event) =>
            isElementOfAnyWindow(event.target) && rootRef.current?.contains(event.target) === true,
        },
      ),
      // The main window hears Undo already. A chat window of its own does not.
      ...(host === window
        ? []
        : [
            registerCommands(
              { "thread.undo": () => undoLatestThreadAction() },
              { view: host, when: (event) => !isEditableFocused(event.target) },
            ),
          ]),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, [context, copyFocused, host, jump, rootRef, step]);
}
