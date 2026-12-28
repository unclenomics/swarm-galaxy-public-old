import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { create } from "zustand";

/** How a chat on a linked computer is read: through the connected computer that links to it. */
const LinkedChat = Schema.Struct({
  viaEnvironmentId: EnvironmentId,
  /** The chat's name when it was opened, until it can be read. */
  title: Schema.NullOr(Schema.String),
});
export type LinkedChat = typeof LinkedChat.Type;

const StoredChats = Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.String, LinkedChat])));
const decodeStored = Schema.decodeUnknownSync(StoredChats);
const encodeStored = Schema.encodeSync(StoredChats);
const STORAGE_KEY = "swarm-galaxy:linked-chats:v1";
/** Enough for every pane and the ones closed lately. */
const KEPT_CHATS = 30;

function readStored(): ReadonlyMap<string, LinkedChat> {
  try {
    return new Map(decodeStored(localStorage.getItem(STORAGE_KEY)));
  } catch {
    return new Map();
  }
}

interface LinkedChatsState {
  readonly byKey: ReadonlyMap<string, LinkedChat>;
  /** Chats to connect to without being asked, because the user moved them there. */
  readonly connect: ReadonlySet<string>;
}

/**
 * Chats that opened through another computer. Their pane and address are those of any other chat,
 * so the pane becomes the ordinary chat once this app is connected to that computer.
 */
export const useGalaxyLinkedChats = create<LinkedChatsState>(() => ({
  byKey: readStored(),
  connect: new Set(),
}));

export function rememberLinkedChat(chat: {
  readonly viaEnvironmentId: EnvironmentId;
  readonly environmentId: ScopedThreadRef["environmentId"];
  readonly threadId: ScopedThreadRef["threadId"];
  readonly title?: string | null | undefined;
  readonly connect?: boolean | undefined;
}): ScopedThreadRef {
  const threadRef = scopeThreadRef(chat.environmentId, chat.threadId);
  const key = scopedThreadKey(threadRef);
  useGalaxyLinkedChats.setState((state) => {
    const byKey = new Map(state.byKey);
    const title = chat.title ?? byKey.get(key)?.title ?? null;
    byKey.delete(key);
    byKey.set(key, { viaEnvironmentId: chat.viaEnvironmentId, title });
    return {
      byKey: new Map([...byKey].slice(-KEPT_CHATS)),
      connect: chat.connect === true ? new Set(state.connect).add(key) : state.connect,
    };
  });
  try {
    localStorage.setItem(
      STORAGE_KEY,
      encodeStored([...useGalaxyLinkedChats.getState().byKey.entries()]),
    );
  } catch {
    // Without storage the chat asks for its computer again after a restart.
  }
  return threadRef;
}
