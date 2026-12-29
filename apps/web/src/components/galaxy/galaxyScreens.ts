import type { GalaxyWindowId } from "./galaxyPaneWindows";

export type GalaxyScreenId = "1" | "2" | "3";
export type GalaxyScreenKind = "main" | "chat";

export interface SavedGalaxyScreen {
  readonly kind: GalaxyScreenKind;
  /** Which chat workspace this screen shows when it is Chat. */
  readonly chatId?: GalaxyWindowId;
}

export type SavedGalaxyScreens = Partial<Record<GalaxyScreenId, SavedGalaxyScreen>>;

export interface ResolvedGalaxyScreen {
  readonly id: GalaxyScreenId;
  readonly kind: GalaxyScreenKind;
  readonly chatId: GalaxyWindowId;
  /** False for the last Main screen, which cannot be switched away. */
  readonly canSwitchToChat: boolean;
}

const DEFAULT_KINDS: Record<GalaxyScreenId, GalaxyScreenKind> = {
  "1": "main",
  "2": "chat",
  "3": "main",
};

const SCREEN_CHAT_IDS: Record<GalaxyScreenId, string> = {
  "1": "screen-1",
  "2": "screen-2",
  "3": "screen-3",
};

export const screenChatId = (id: GalaxyScreenId): string => SCREEN_CHAT_IDS[id];

export const isScreenChatId = (id: string): boolean =>
  id === "screen-1" || id === "screen-2" || id === "screen-3";

const defaultChatId = (id: GalaxyScreenId): GalaxyWindowId =>
  id === "2" ? null : SCREEN_CHAT_IDS[id];

/**
 * Resolves the kind and chat workspace of every active screen.
 * At least one active screen is always Main, and no two Chat screens share a chat group.
 */
export function resolveActiveScreens(
  activeIds: ReadonlyArray<GalaxyScreenId>,
  saved?: SavedGalaxyScreens,
): ReadonlyArray<ResolvedGalaxyScreen> {
  const kinds = new Map<GalaxyScreenId, GalaxyScreenKind>();
  for (const id of activeIds) {
    kinds.set(id, saved?.[id]?.kind ?? DEFAULT_KINDS[id]);
  }
  const hasMain = activeIds.some((id) => kinds.get(id) === "main");
  if (!hasMain && activeIds.length > 0) {
    // Screen 1 falls back to Main if disconnecting monitors left only Chat screens.
    const fallback = activeIds.includes("1") ? "1" : activeIds[0]!;
    kinds.set(fallback, "main");
  }
  const mainCount = activeIds.filter((id) => kinds.get(id) === "main").length;
  const takenChatIds = new Set<GalaxyWindowId>();
  const resolved: ResolvedGalaxyScreen[] = [];
  for (const id of activeIds) {
    const kind = kinds.get(id)!;
    const savedChatId = saved?.[id]?.chatId;
    let chatId: GalaxyWindowId = savedChatId !== undefined ? savedChatId : defaultChatId(id);
    if (kind === "chat") {
      if (takenChatIds.has(chatId)) {
        chatId = SCREEN_CHAT_IDS[id];
      }
      takenChatIds.add(chatId);
    }
    resolved.push({
      id,
      kind,
      chatId,
      canSwitchToChat: kind === "main" && mainCount > 1,
    });
  }
  return resolved;
}

export interface ScreenSwitchResult {
  readonly screens: SavedGalaxyScreens;
  /** Screen chat group to fold when a screen switches from Chat to Main. */
  readonly foldChatId: string | null;
  /** Chat group to ensure/unfold when a screen switches from Main to Chat. */
  readonly unfoldChatId: GalaxyWindowId | undefined;
  /** The chat group now shown by the switched screen, when switching to Chat. */
  readonly activeChatId: GalaxyWindowId | undefined;
}

/**
 * Switches one active screen between Main and Chat.
 * Returns null if the screen cannot be switched (e.g., it is the last Main screen).
 */
export function switchScreenKind(
  activeIds: ReadonlyArray<GalaxyScreenId>,
  saved: SavedGalaxyScreens | undefined,
  targetId: GalaxyScreenId,
  nextKind: GalaxyScreenKind,
  hasChatsIn: (windowId: GalaxyWindowId) => boolean,
): ScreenSwitchResult | null {
  const current = resolveActiveScreens(activeIds, saved);
  const target = current.find((entry) => entry.id === targetId);
  if (!target || target.kind === nextKind) return null;
  if (nextKind === "chat" && !target.canSwitchToChat) return null;

  const nextScreens: Partial<Record<GalaxyScreenId, SavedGalaxyScreen>> = { ...saved };
  // A disconnected monitor can leave a visible Main saved as Chat. Keep what is on screen.
  for (const entry of current) {
    nextScreens[entry.id] = { kind: entry.kind, chatId: entry.chatId };
  }

  if (nextKind === "main") {
    nextScreens[targetId] = { kind: "main", chatId: target.chatId };
    return {
      screens: nextScreens,
      foldChatId: target.chatId !== null && isScreenChatId(target.chatId) ? target.chatId : null,
      unfoldChatId: undefined,
      activeChatId: undefined,
    };
  }

  // Switching Main -> Chat: keep this screen's own chat group if free, or claim the primary group
  // when no other Chat screen is using it and this screen has no chats of its own yet.
  const usedByOtherChats = new Set<GalaxyWindowId>(
    current
      .filter((entry) => entry.id !== targetId && entry.kind === "chat")
      .map((entry) => entry.chatId),
  );
  const savedTargetChatId = saved?.[targetId]?.chatId;
  let chosen: GalaxyWindowId =
    savedTargetChatId !== undefined ? savedTargetChatId : defaultChatId(targetId);
  if (usedByOtherChats.has(chosen)) {
    chosen = SCREEN_CHAT_IDS[targetId];
  }
  if (chosen !== null && !usedByOtherChats.has(null) && !hasChatsIn(chosen) && hasChatsIn(null)) {
    chosen = null;
  }
  nextScreens[targetId] = { kind: "chat", chatId: chosen };
  return {
    screens: nextScreens,
    foldChatId: null,
    unfoldChatId: chosen,
    activeChatId: chosen,
  };
}
