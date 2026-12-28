import { useState } from "react";

import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironment,
} from "../../state/environments";
import { hasGalaxyBoardCapability } from "./galaxyShell";

const STORAGE_KEY = "swarm-galaxy:has-board:v1";

/** The last answer, for code outside a component. */
export function chatsOpenInGalaxy(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * Whether chats open in the Swarm Galaxy workspace. A stock T3 server has no board, so its chats
 * keep T3's own page. Until the servers answer, the last answer counts.
 */
export function useChatsInGalaxy(): boolean {
  const [known, setKnown] = useState(chatsOpenInGalaxy);
  const { environments } = useEnvironments();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const primary = usePrimaryEnvironment();
  const hasBoard = hasGalaxyBoardCapability({ environments, connectedEnvironmentIds, primary });
  if (hasBoard && !known) {
    setKnown(true);
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // Without storage the next start shows T3's page until a server answers.
    }
  }
  return hasBoard || known;
}
