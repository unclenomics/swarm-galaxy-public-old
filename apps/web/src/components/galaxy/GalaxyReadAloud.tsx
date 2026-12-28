import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useRef } from "react";

import { useThreadVisibleTurnItems } from "../../state/entities";
import { GalaxyTtsControls } from "./GalaxyTtsControls";
import { createAutoReadTracker, getTtsEnabled, speakText } from "./galaxyTts";

/** A reply that is still being written is read once it stops growing. */
const AUTO_READ_DEBOUNCE_MS = 500;

/** Returns the latest non-empty assistant message text from projected turn items. */
export function extractLatestAssistantText(
  items: ReadonlyArray<Pick<OrchestrationV2ProjectedTurnItem, "item">>,
): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]?.item;
    if (item?.type === "assistant_message") {
      const text = item.text.trim();
      if (text.length > 0) return text;
    }
  }
  return null;
}

/** Reads new replies of the chat in use, and holds the voice settings. */
export function GalaxyReadAloud({
  threadRef,
  threadKey,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly threadKey: string | null;
}) {
  const text = extractLatestAssistantText(useThreadVisibleTurnItems(threadRef));
  const tracker = useRef<ReturnType<typeof createAutoReadTracker> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- speaks a finished reply through the browser's speech engine
  useEffect(() => {
    tracker.current ??= createAutoReadTracker();
    const { current } = tracker;
    // The reply that was already there is not news.
    if (!current.isInitialized() && text !== null) {
      current.observe(text, { threadKey, enabled: false });
      return;
    }
    const timer = window.setTimeout(() => {
      const next = current.observe(text, { threadKey, enabled: getTtsEnabled() });
      if (next) void speakText(next);
    }, AUTO_READ_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [text, threadKey]);
  return <GalaxyTtsControls latestAssistantText={text} />;
}
