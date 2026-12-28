import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Schema from "effect/Schema";
import { useEffect } from "react";

import { openThreadPopout, useThreadPopoutStore } from "../../threadPopoutStore";

const STORAGE_KEY = "swarm-galaxy:small-windows:v1";
/** Long enough for the app to be gone, when what looked like a closed window was the app quitting. */
const QUIT_MS = 2_000;

const StoredKeys = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeKeys = Schema.decodeUnknownSync(StoredKeys);
const encodeKeys = Schema.encodeSync(StoredKeys);

function readKeys(): ReadonlyArray<string> {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === null ? [] : decodeKeys(stored);
  } catch {
    return [];
  }
}

function saveKeys(): void {
  try {
    const keys = useThreadPopoutStore.getState().popouts.map((popout) => popout.key);
    localStorage.setItem(STORAGE_KEY, encodeKeys(keys));
    void window.desktopBridge?.flushLocalStorage?.().catch(() => undefined);
  } catch {
    // Without storage the small windows are not opened again.
  }
}

let started = false;

function start(): void {
  if (started) return;
  started = true;
  const opened = readKeys().map((key) => {
    const threadRef = parseScopedThreadKey(key);
    // One that cannot open leaves its chat where it is, in the list.
    return threadRef === null
      ? null
      : openThreadPopout(threadRef, () => import("../threadPopoutChat")).catch(() => false);
  });
  // Saving before all of them are open would forget the others.
  void Promise.all(opened).then(() => {
    let timer: number | null = null;
    saveKeys();
    useThreadPopoutStore.subscribe((state, previous) => {
      if (state.popouts === previous.popouts) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      if (state.popouts.length > previous.popouts.length) saveKeys();
      else timer = window.setTimeout(saveKeys, QUIT_MS);
    });
  });
}

/** Opens the chats that were in small windows of their own when the app was closed. */
export function useSmallWindows(enabled: boolean): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens native windows, once for as long as the app runs
  useEffect(() => {
    if (enabled) start();
  }, [enabled]);
}
