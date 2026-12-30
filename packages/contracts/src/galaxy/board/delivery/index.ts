export const targets = ["windows-x64", "linux-x64"] as const;
export type Target = (typeof targets)[number];
export const steps = [
  "schedule",
  "cancel",
  "build",
  "verify",
  "approve",
  "publish",
  "retry",
  "rollback",
] as const;
export type Step = (typeof steps)[number];
export interface Artifact {
  revision: string;
  serial: number;
  digest: string;
  size: number;
}
export interface Channel {
  target: Target;
  version: number;
  active: Artifact;
  previous?: Artifact;
  scheduled?: string;
  candidate?: Artifact;
  phase: "idle" | "built" | "verified" | "approved" | "failed";
  history: string[];
}
export function channel(target: Target, active: Artifact): Channel {
  return { target, active, version: 0, phase: "idle", history: [] };
}
export function advance(state: Channel, step: Step, input: unknown, failure = false): Channel {
  const args = input as Record<string, unknown>;
  if (!args || args.target !== state.target || args.version !== state.version)
    throw Error("Refresh this channel");
  const next = structuredClone(state);
  const revision = args.revision;
  const candidate = state.candidate;
  if (step === "schedule" || step === "build") {
    if (
      typeof revision !== "string" ||
      !/^[a-f0-9]{40}$/.test(revision) ||
      candidate ||
      (state.scheduled && (step === "schedule" || state.scheduled !== revision))
    )
      throw Error("Choose an available revision");
    if (step === "schedule") next.scheduled = revision;
    else {
      const { digest, size } = args;
      if (
        digest === state.active.digest ||
        typeof digest !== "string" ||
        !/^[a-f0-9]{64}$/.test(digest) ||
        typeof size !== "number" ||
        !Number.isSafeInteger(size) ||
        size < 1 ||
        size >= 1500000000
      )
        throw Error("Invalid artifact");
      next.candidate = { revision, digest, size, serial: state.active.serial + 1 };
      delete next.scheduled;
      next.phase = "built";
    }
  } else if (step === "cancel") {
    if (!state.scheduled && !candidate) throw Error("Nothing pending");
    delete next.scheduled;
    delete next.candidate;
    next.phase = "idle";
  } else if (step === "rollback") {
    if (!state.previous || candidate || state.scheduled || args.digest !== state.previous.digest)
      throw Error("No matching backup");
    next.candidate = { ...state.previous, serial: state.active.serial + 1 };
    next.phase = "built";
  } else {
    if (!candidate || args.digest !== candidate.digest || args.serial !== candidate.serial)
      throw Error("Candidate changed");
    if (step === "verify" && state.phase === "built") next.phase = "verified";
    else if (step === "approve" && state.phase === "verified") next.phase = "approved";
    else if (
      (step === "publish" && state.phase === "approved") ||
      (step === "retry" && state.phase === "failed")
    ) {
      if (failure) next.phase = "failed";
      else {
        next.previous = state.active;
        next.active = candidate;
        delete next.candidate;
        next.phase = "idle";
      }
    } else throw Error("Check verification and approval first");
  }
  next.version++;
  next.history.unshift(
    [next.version, step, next.phase, (next.candidate ?? next.active).revision.slice(0, 8)].join(
      " · ",
    ),
  );
  return next;
}
