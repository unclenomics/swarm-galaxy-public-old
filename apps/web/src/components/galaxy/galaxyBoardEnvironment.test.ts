import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { pickBoardEnvironment } from "./galaxyBoardEnvironment";

const computer = (id: string, galaxyBoard = true) => ({
  environmentId: id as EnvironmentId,
  connection: { phase: "connected" },
  serverConfig: { environment: { capabilities: galaxyBoard ? { galaxyBoard } : {} } },
});
const desktop = computer("desktop");
const laptop = computer("laptop");
const pick = (input: Partial<Parameters<typeof pickBoardEnvironment>[0]>) => {
  const { environment, missing } = pickBoardEnvironment({
    environments: [laptop, desktop],
    connectedIds: [laptop.environmentId, desktop.environmentId],
    chosenId: null,
    hubId: null,
    primaryId: "laptop",
    ...input,
  });
  return [environment?.environmentId ?? null, missing?.environmentId ?? null];
};

describe("pickBoardEnvironment", () => {
  it("opens the main computer's board on a linked one, not the linked one's own", () => {
    expect(pick({ hubId: "desktop" })).toEqual(["desktop", null]);
  });
  it("opens this computer's own board when it follows none", () => {
    expect(pick({})).toEqual(["laptop", null]);
  });
  it("follows the choice in Settings over the main computer", () => {
    expect(pick({ hubId: "desktop", chosenId: "laptop" })).toEqual(["laptop", null]);
  });
  it("names the computer that is away instead of showing another board", () => {
    expect(pick({ hubId: "desktop", connectedIds: [laptop.environmentId] })).toEqual([
      null,
      "desktop",
    ]);
  });
  it("ignores a computer this app no longer knows", () => {
    expect(pick({ hubId: "gone", chosenId: "gone-too" })).toEqual(["laptop", null]);
  });
});
