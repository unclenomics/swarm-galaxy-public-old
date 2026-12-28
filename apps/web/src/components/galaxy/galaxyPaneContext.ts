import { createContext } from "react";

/** True inside a pane of Swarm Galaxy, where a message can go to another chat. */
export const GalaxyPaneContext = createContext(false);
