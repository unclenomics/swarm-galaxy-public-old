/**
 * Shared workspace model: one galaxy made of solar systems, each with planets (SAAS-024).
 *
 * Every machine in the workspace is a solar system and every slot on that machine is a planet.
 * Slot names (such as D1 or L1) and existing worker commands remain unchanged.
 */

export type SolarSystemKind = "home" | "cloud";
export type SolarSystemOs = "windows" | "linux";
export type SolarSystemStatus = "online" | "offline";
export type PlanetState = "idle" | "busy" | "offline" | "off";

export interface GalaxyPlanet {
  readonly id: string;
  readonly slotId: string;
  readonly name: string;
  readonly number: number;
  readonly mode: string;
  readonly kind: string;
  readonly state: PlanetState;
  readonly used: number;
  readonly cap: number;
  readonly taskId: string;
  readonly threadId: string;
  readonly detail: string;
}

export interface GalaxySolarSystem {
  readonly id: string;
  readonly name: string;
  readonly host: string;
  readonly kind: SolarSystemKind;
  readonly isHome: boolean;
  readonly os: SolarSystemOs;
  readonly online: boolean;
  readonly status: SolarSystemStatus;
  readonly offlineReason: string;
  readonly planets: ReadonlyArray<GalaxyPlanet>;
}

export interface GalaxyWorkspace {
  readonly name: string;
  readonly solarSystems: ReadonlyArray<GalaxySolarSystem>;
}

export interface LocalEnvironmentInput {
  readonly environmentId: string;
  readonly label: string;
  readonly os?: string | undefined;
}

export interface PeerEnvironmentInput {
  readonly environmentId: string;
  readonly label: string;
  readonly status: "reachable" | "unreachable" | "expired";
  readonly lastError?: string | null | undefined;
  readonly os?: string | undefined;
}

export interface BoardPlanetInput {
  readonly id?: string | undefined;
  readonly slot_id?: string | undefined;
  readonly slotId?: string | undefined;
  readonly name?: string | undefined;
  readonly number?: number | undefined;
  readonly mode?: string | undefined;
  readonly kind?: string | undefined;
  readonly state?: string | undefined;
  readonly used?: number | undefined;
  readonly cap?: number | undefined;
  readonly task_id?: string | undefined;
  readonly taskId?: string | undefined;
  readonly thread_id?: string | undefined;
  readonly threadId?: string | undefined;
  readonly detail?: string | undefined;
}

export interface BoardSolarSystemInput {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly host?: string | undefined;
  readonly kind?: string | undefined;
  readonly is_home?: boolean | undefined;
  readonly isHome?: boolean | undefined;
  readonly os?: string | undefined;
  readonly online?: boolean | undefined;
  readonly status?: string | undefined;
  readonly offline_reason?: string | undefined;
  readonly offlineReason?: string | undefined;
  readonly planets?: ReadonlyArray<BoardPlanetInput> | undefined;
}

export interface BuildGalaxyWorkspaceInput {
  readonly galaxyName?: string | undefined;
  readonly local: LocalEnvironmentInput;
  readonly peers?: ReadonlyArray<PeerEnvironmentInput> | undefined;
  readonly boardSystems?: ReadonlyArray<BoardSolarSystemInput> | undefined;
}

export function normalizeSolarSystemOs(
  raw: string | null | undefined,
  fallback: SolarSystemOs = "windows",
): SolarSystemOs {
  const value = (raw ?? "").trim().toLowerCase();
  if (
    value.includes("linux") ||
    value.includes("steam") ||
    value.includes("deck") ||
    value.includes("ubuntu") ||
    value.includes("debian") ||
    value.includes("arch")
  ) {
    return "linux";
  }
  if (value.includes("win") || value === "nt") {
    return "windows";
  }
  return fallback;
}

function normalizePlanetState(
  raw: string | undefined,
  used: number,
  cap: number,
  mode: string,
  systemOnline: boolean,
): PlanetState {
  const value = (raw ?? "").trim().toLowerCase();
  if (mode === "off" && used === 0) return "off";
  if (
    used > 0 ||
    value === "busy" ||
    value === "working" ||
    value === "compiling" ||
    value === "filming"
  ) {
    return "busy";
  }
  if (!systemOnline || value === "offline" || (used === 0 && cap === 0)) {
    return "offline";
  }
  return "idle";
}

function normalizePlanet(
  planet: BoardPlanetInput,
  systemOnline: boolean,
  index: number,
): GalaxyPlanet {
  const slotId = (planet.slotId ?? planet.slot_id ?? planet.id ?? "").trim();
  const number =
    typeof planet.number === "number" && Number.isFinite(planet.number) ? planet.number : index + 1;
  const mode = (planet.mode ?? "headless").trim().toLowerCase() || "headless";
  const kind = (planet.kind ?? (mode === "unity" ? "unity" : "headless")).trim().toLowerCase();
  const used = typeof planet.used === "number" && Number.isFinite(planet.used) ? planet.used : 0;
  const cap = typeof planet.cap === "number" && Number.isFinite(planet.cap) ? planet.cap : 2;
  const id = slotId || `P${number}`;
  return {
    id,
    slotId: id,
    name: (planet.name ?? "").trim() || `Planet ${id}`,
    number,
    mode,
    kind,
    state: normalizePlanetState(planet.state, used, cap, mode, systemOnline),
    used,
    cap,
    taskId: (planet.taskId ?? planet.task_id ?? "").trim(),
    threadId: (planet.threadId ?? planet.thread_id ?? "").trim(),
    detail: (planet.detail ?? "").trim() || "empty",
  };
}

function matchesBoardSystem(
  candidate: BoardSolarSystemInput,
  targetId: string,
  targetLabel: string,
): boolean {
  const cid = (candidate.id ?? "").trim().toLowerCase();
  const cname = (candidate.name ?? "").trim().toLowerCase();
  const chost = (candidate.host ?? "").trim().toLowerCase();
  const tid = targetId.trim().toLowerCase();
  const tlabel = targetLabel.trim().toLowerCase();
  if (cid && (cid === tid || cid === tlabel)) return true;
  if (cname && (cname === tlabel || tlabel.includes(cname) || cname.includes(tlabel))) return true;
  if (chost && (chost === tlabel || tlabel.includes(chost))) return true;
  return false;
}

export function buildGalaxyWorkspace(input: BuildGalaxyWorkspaceInput): GalaxyWorkspace {
  const boardSystems = [...(input.boardSystems ?? [])];
  const usedBoardIndices = new Set<number>();

  const claimBoard = (
    matcher: (entry: BoardSolarSystemInput) => boolean,
  ): BoardSolarSystemInput | undefined => {
    const idx = boardSystems.findIndex((entry, i) => !usedBoardIndices.has(i) && matcher(entry));
    if (idx === -1) return undefined;
    usedBoardIndices.add(idx);
    return boardSystems[idx];
  };

  const systems: GalaxySolarSystem[] = [];

  // 1. Home PC — always first and marked as home.
  const homeBoard =
    claimBoard((b) => Boolean(b.isHome ?? b.is_home)) ??
    claimBoard((b) => matchesBoardSystem(b, input.local.environmentId, input.local.label));
  const homeOnline = homeBoard?.online ?? true;
  const homeOs = normalizeSolarSystemOs(input.local.os ?? homeBoard?.os, "windows");
  systems.push({
    id: input.local.environmentId,
    name: (homeBoard?.name ?? "").trim() || input.local.label.trim() || "Home PC",
    host: (homeBoard?.host ?? "").trim() || input.local.label.trim() || input.local.environmentId,
    kind: "home",
    isHome: true,
    os: homeOs,
    online: homeOnline,
    status: homeOnline ? "online" : "offline",
    offlineReason: homeOnline
      ? ""
      : (homeBoard?.offlineReason ?? homeBoard?.offline_reason ?? "Offline"),
    planets: (homeBoard?.planets ?? []).map((p, idx) => normalizePlanet(p, homeOnline, idx)),
  });

  // 2. Linked peer environments — additional home solar systems.
  for (const peer of input.peers ?? []) {
    if (peer.environmentId === input.local.environmentId) continue;
    const peerBoard = claimBoard((b) => matchesBoardSystem(b, peer.environmentId, peer.label));
    const peerReachable = peer.status === "reachable";
    const online = peerReachable && (peerBoard?.online ?? true);
    const os = normalizeSolarSystemOs(peer.os ?? peerBoard?.os ?? peer.label, "windows");
    const offlineReason = online
      ? ""
      : (
          peer.lastError ??
          peerBoard?.offlineReason ??
          peerBoard?.offline_reason ??
          "Offline"
        ).trim() || "Offline";
    systems.push({
      id: peer.environmentId,
      name: (peerBoard?.name ?? "").trim() || peer.label.trim() || peer.environmentId,
      host: (peerBoard?.host ?? "").trim() || peer.label.trim() || peer.environmentId,
      kind: peerBoard?.kind === "cloud" ? "cloud" : "home",
      isHome: false,
      os,
      online,
      status: online ? "online" : "offline",
      offlineReason,
      planets: (peerBoard?.planets ?? []).map((p, idx) => normalizePlanet(p, online, idx)),
    });
  }

  // 3. Any remaining solar systems reported by the board (e.g. a second home PC or cloud system).
  boardSystems.forEach((entry, idx) => {
    if (usedBoardIndices.has(idx)) return;
    const id = (entry.id ?? entry.name ?? `system-${idx + 1}`).trim();
    const kind: SolarSystemKind = entry.kind === "cloud" ? "cloud" : "home";
    const online =
      typeof entry.online === "boolean"
        ? entry.online
        : (entry.status ?? "").toLowerCase() !== "offline";
    systems.push({
      id,
      name: (entry.name ?? "").trim() || id,
      host: (entry.host ?? "").trim() || (entry.name ?? "").trim() || id,
      kind,
      isHome: false,
      os: normalizeSolarSystemOs(entry.os ?? entry.name, kind === "cloud" ? "linux" : "windows"),
      online,
      status: online ? "online" : "offline",
      offlineReason: online ? "" : (entry.offlineReason ?? entry.offline_reason ?? "Offline"),
      planets: (entry.planets ?? []).map((p, pIdx) => normalizePlanet(p, online, pIdx)),
    });
  });

  // Order: home PC first, other home solar systems next, cloud solar systems last.
  systems.sort((a, b) => {
    const rank = (s: GalaxySolarSystem) => (s.isHome ? 0 : s.kind === "home" ? 1 : 2);
    return rank(a) - rank(b);
  });

  return {
    name: (input.galaxyName ?? "").trim() || "Galaxy",
    solarSystems: systems,
  };
}

export function findPlanetBySlotId(
  workspace: GalaxyWorkspace,
  slotId: string,
): { readonly solarSystem: GalaxySolarSystem; readonly planet: GalaxyPlanet } | null {
  const want = slotId.trim().toUpperCase();
  if (!want) return null;
  for (const solarSystem of workspace.solarSystems) {
    for (const planet of solarSystem.planets) {
      if (planet.slotId.toUpperCase() === want || planet.id.toUpperCase() === want) {
        return { solarSystem, planet };
      }
    }
  }
  return null;
}
