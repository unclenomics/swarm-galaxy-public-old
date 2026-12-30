import { describe, expect, it } from "vite-plus/test";

import {
  buildGalaxyWorkspace,
  findPlanetBySlotId,
  normalizeSolarSystemOs,
} from "./SolarSystems.ts";

describe("SolarSystems (SAAS-024)", () => {
  it("lists the home desktop first as home, with a second home laptop and planets preserving slot IDs", () => {
    const galaxy = buildGalaxyWorkspace({
      local: {
        environmentId: "env-home-1",
        label: "Desktop",
        os: "windows",
      },
      peers: [
        {
          environmentId: "env-home-2",
          label: "Laptop",
          status: "reachable",
          os: "windows",
        },
      ],
      boardSystems: [
        {
          id: "desktop",
          name: "Desktop",
          kind: "home",
          is_home: true,
          os: "windows",
          online: true,
          planets: [
            {
              id: "D1",
              number: 1,
              mode: "headless",
              state: "busy",
              used: 1,
              cap: 2,
              task_id: "TASK-1",
            },
            { id: "D2", number: 2, mode: "headless", state: "idle", used: 0, cap: 2 },
          ],
        },
        {
          id: "laptop",
          name: "Laptop",
          kind: "home",
          is_home: false,
          os: "windows",
          online: true,
          planets: [
            { id: "L1", number: 1, mode: "headless", state: "idle", used: 0, cap: 2 },
            { id: "L2", number: 2, mode: "headless", state: "idle", used: 0, cap: 2 },
          ],
        },
      ],
    });

    expect(galaxy.name).toBe("Galaxy");
    expect(galaxy.solarSystems).toHaveLength(2);

    const [home, laptop] = galaxy.solarSystems;
    expect(home).toMatchObject({
      id: "env-home-1",
      name: "Desktop",
      kind: "home",
      isHome: true,
      os: "windows",
      online: true,
      status: "online",
    });
    expect(home?.planets.map((p) => p.slotId)).toEqual(["D1", "D2"]);
    expect(home?.planets[0]).toMatchObject({
      id: "D1",
      slotId: "D1",
      name: "Planet D1",
      state: "busy",
      taskId: "TASK-1",
    });

    expect(laptop).toMatchObject({
      id: "env-home-2",
      name: "Laptop",
      kind: "home",
      isHome: false,
      os: "windows",
      online: true,
      status: "online",
    });
    expect(laptop?.planets.map((p) => p.slotId)).toEqual(["L1", "L2"]);
  });

  it("marks the laptop solar system and its idle planets offline when the laptop is turned off", () => {
    const galaxy = buildGalaxyWorkspace({
      local: {
        environmentId: "env-home-1",
        label: "Desktop",
        os: "windows",
      },
      peers: [
        {
          environmentId: "env-home-2",
          label: "Laptop",
          status: "unreachable",
          lastError: "Laptop offline",
          os: "windows",
        },
      ],
      boardSystems: [
        {
          id: "laptop",
          name: "Laptop",
          kind: "home",
          is_home: false,
          os: "windows",
          online: true,
          planets: [{ id: "L1", number: 1, mode: "headless", state: "idle", used: 0, cap: 2 }],
        },
      ],
    });

    const laptop = galaxy.solarSystems.find((s) => s.id === "env-home-2");
    expect(laptop).toMatchObject({
      name: "Laptop",
      kind: "home",
      isHome: false,
      online: false,
      status: "offline",
      offlineReason: "Laptop offline",
    });
    expect(laptop?.planets[0]).toMatchObject({
      id: "L1",
      slotId: "L1",
      state: "offline",
    });
  });

  it("keeps home solar systems ahead of cloud solar systems and resolves planets by slot id", () => {
    const galaxy = buildGalaxyWorkspace({
      local: { environmentId: "env-1", label: "Home Desktop", os: "windows" },
      boardSystems: [
        {
          id: "cloud-1",
          name: "Cloud Builder",
          kind: "cloud",
          os: "linux",
          online: true,
          planets: [{ id: "C1", number: 1, mode: "headless", state: "idle", used: 0, cap: 2 }],
        },
        {
          id: "desktop",
          name: "Home Desktop",
          kind: "home",
          is_home: true,
          os: "windows",
          online: true,
          planets: [{ id: "D1", number: 1, mode: "headless", state: "idle", used: 0, cap: 2 }],
        },
        {
          id: "deck",
          name: "Handheld",
          kind: "home",
          is_home: false,
          os: "linux",
          online: true,
          planets: [{ id: "SD1", number: 1, mode: "headless", state: "idle", used: 0, cap: 1 }],
        },
      ],
    });

    expect(galaxy.solarSystems.map((s) => [s.name, s.kind, s.isHome, s.os])).toEqual([
      ["Home Desktop", "home", true, "windows"],
      ["Handheld", "home", false, "linux"],
      ["Cloud Builder", "cloud", false, "linux"],
    ]);

    const found = findPlanetBySlotId(galaxy, "d1");
    expect(found?.solarSystem.isHome).toBe(true);
    expect(found?.planet.slotId).toBe("D1");
  });

  it("normalizes OS hints to windows or linux", () => {
    expect(normalizeSolarSystemOs("win32")).toBe("windows");
    expect(normalizeSolarSystemOs("linux")).toBe("linux");
    expect(normalizeSolarSystemOs("SteamOS")).toBe("linux");
    expect(normalizeSolarSystemOs(undefined, "windows")).toBe("windows");
  });
});
