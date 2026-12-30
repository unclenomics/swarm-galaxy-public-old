import {
  resolveDeviceHubAccess,
  withDeviceHubQuery,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { decodeBoard } from "@t3tools/contracts/galaxy/boardLink";
import { GALAXY_BOARD_ROUTE_PREFIX } from "@t3tools/shared/devProxy";
import * as Option from "effect/Option";
import { GALAXY_VIEW_NAME } from "../../../state/galaxy";

import { runtime } from "../../../lib/runtime";
import { usePreparedConnection } from "../../../state/session";
import { BoardScreen, type BoardControls } from "./BoardScreen";

export function LinkedBoard(props: BoardControls & { readonly environmentId: EnvironmentId }) {
  const connection = usePreparedConnection(props.environmentId);
  const read = async (signal: AbortSignal) => {
    if (Option.isNone(connection)) throw new Error("Disconnected");
    const access = await runtime.runPromise(
      resolveDeviceHubAccess({
        prepared: connection.value,
        hubBasePath: GALAXY_BOARD_ROUTE_PREFIX + "/native/snapshot",
      }),
      { signal },
    );
    const response = await fetch(withDeviceHubQuery(access.httpBase, access), {
      credentials: access.credentials ? "include" : "omit",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal,
    });
    if (!response.ok) throw new Error("Board unavailable");
    return decodeBoard(await response.json());
  };
  return <BoardScreen title={GALAXY_VIEW_NAME} {...props} read={read} />;
}
