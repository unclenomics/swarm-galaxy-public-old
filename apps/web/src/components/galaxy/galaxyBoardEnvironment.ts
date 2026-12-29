import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironment,
} from "../../state/environments";
import { environmentSupportsGalaxyBoard, type GalaxyCapabilityEnvironment } from "./galaxyShell";
import { useGalaxyViewState } from "./galaxyViewState";

/**
 * The computer whose board to show. The board runs on one computer, but every Swarm Galaxy server
 * says it can serve one, so this device's own server is only the answer when nothing names another:
 * the choice in Settings, or else the computer this one takes its shared settings from.
 */
export function pickBoardEnvironment<E extends GalaxyCapabilityEnvironment>(input: {
  readonly environments: ReadonlyArray<E>;
  readonly connectedIds: ReadonlyArray<EnvironmentId>;
  readonly chosenId: string | null;
  readonly hubId: string | null;
  readonly primaryId: string | null;
}): {
  readonly environment: E | null;
  /** The computer that should show its board and cannot now. Another one never takes its place. */
  readonly missing: E | null;
} {
  const wantedId = [input.chosenId, input.hubId].find(
    (id) => id !== null && input.environments.some((entry) => entry.environmentId === id),
  );
  const withBoard = input.environments.filter(
    (entry) =>
      input.connectedIds.includes(entry.environmentId) && environmentSupportsGalaxyBoard(entry),
  );
  if (wantedId !== undefined) {
    const environment = withBoard.find((entry) => entry.environmentId === wantedId) ?? null;
    const missing =
      environment === null
        ? (input.environments.find((entry) => entry.environmentId === wantedId) ?? null)
        : null;
    return { environment, missing };
  }
  return {
    environment:
      withBoard.find((entry) => entry.environmentId === input.primaryId) ?? withBoard[0] ?? null,
    missing: null,
  };
}

export function useBoardEnvironment() {
  const [view, updateView] = useGalaxyViewState();
  const { environments } = useEnvironments();
  const connectedIds = useConnectedEnvironmentIds();
  const primary = usePrimaryEnvironment();
  const inputs = {
    environments,
    connectedIds,
    // A client without a server of its own, such as a phone, goes by what the others follow.
    hubId:
      [primary, ...environments]
        .map((entry) => entry?.serverConfig?.settings.providerSharing.hub?.environmentId)
        .find((id) => id !== undefined) ?? null,
    primaryId: primary?.environmentId ?? null,
  };
  const chosenId = view.boardEnvironmentId ?? null;
  return {
    ...pickBoardEnvironment({ ...inputs, chosenId }),
    /** What shows when no computer is chosen. */
    automatic: pickBoardEnvironment({ ...inputs, chosenId: null }),
    chosenId,
    choose: (boardEnvironmentId: string | null) => updateView({ boardEnvironmentId }),
  };
}
