import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";

const GalaxyScreenState = Schema.Struct({
  kind: Schema.Literals(["main", "chat"]),
  chatId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const GalaxyViewState = Schema.Struct({
  /** What an older version's board menu last showed. No longer read. */
  environmentId: Schema.NullOr(Schema.String),
  /** The computer chosen in Settings to show its board. Null or left out picks it automatically. */
  boardEnvironmentId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Null follows the screen size: open on wide screens, collapsed on small ones. */
  chatOpen: Schema.NullOr(Schema.Boolean),
  /** The one chat an older version had open. */
  chatThreadKey: Schema.NullOr(Schema.String),
  /** The chats cover the board where both would fit. */
  chatCovers: Schema.optionalKey(Schema.Boolean),
  /**
   * Whether the user wants the chats in a window of their own, with one monitor and with more.
   * Left out, they get one as soon as there is a second monitor.
   */
  chatWindow: Schema.optionalKey(
    Schema.Struct({
      one: Schema.optionalKey(Schema.Boolean),
      more: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  /** Whether each screen (1, 2, 3) shows Main or Chat, and which chat group it holds. */
  screens: Schema.optionalKey(
    Schema.Struct({
      "1": Schema.optionalKey(GalaxyScreenState),
      "2": Schema.optionalKey(GalaxyScreenState),
      "3": Schema.optionalKey(GalaxyScreenState),
    }),
  ),
});

export type GalaxyView = typeof GalaxyViewState.Type;

const INITIAL: GalaxyView = {
  environmentId: null,
  chatOpen: null,
  chatThreadKey: null,
};

export function useGalaxyViewState() {
  const [state, setState] = useLocalStorage("swarm-galaxy:view", INITIAL, GalaxyViewState);
  return [
    state,
    (change: Partial<GalaxyView>) => {
      setState((current) => ({ ...current, ...change }));
      void window.desktopBridge?.flushLocalStorage?.().catch(() => undefined);
    },
  ] as const;
}
