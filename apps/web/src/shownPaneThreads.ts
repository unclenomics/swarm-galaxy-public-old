/**
 * The chats on screen, by thread key. Notices and dialogs of these count as shown even though the
 * page address names only one of them.
 */
let shown: ReadonlySet<string> = new Set();
/** What each window shows, by the window's own object. */
const shownBy = new Map<object, ReadonlyArray<string>>();
const shownListeners = new Set<() => void>();

export function setShownPaneThreads(window: object, keys: ReadonlyArray<string>): void {
  if (keys.length === 0) shownBy.delete(window);
  else shownBy.set(window, keys);
  const next = new Set([...shownBy.values()].flat());
  if (next.size === shown.size && [...next].every((key) => shown.has(key))) return;
  shown = next;
  for (const listener of shownListeners) listener();
}

export const shownPaneThreads = () => shown;

export function subscribeShownPaneThreads(listener: () => void): () => void {
  shownListeners.add(listener);
  return () => shownListeners.delete(listener);
}
