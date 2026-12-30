export const tiers = ["Core", "Pro", "Expert"] as const;
export const tasks = ["Draft", "Build", "Review"] as const;
export const levels = ["Low", "Average", "High"] as const;
export const colors = ["Ocean", "Violet", "Amber"] as const;
export type Tier = (typeof tiers)[number];
export type Task = (typeof tasks)[number];
type Level = (typeof levels)[number];
export interface Account {
  id: string;
  owner: string;
  allowed: string[];
  linked: boolean;
  verified: boolean;
  enabled: boolean;
  shared: boolean;
  remaining: number;
  floor: number;
  color: (typeof colors)[number];
}
export interface Model {
  id: string;
  account: string;
  tier: Tier;
  rank: number;
  enabled: boolean;
  paid: boolean;
  context: number;
}
export interface Request {
  machine: string;
  task: Task;
  tier?: Tier;
  ticket?: string;
}
export interface Assignment {
  model: string;
  account: string;
  machine: string;
  billing: "Included" | "Paid";
}
export interface Fleet {
  revision: number;
  machines: { id: string; level: Level; overflow: boolean; context: number; detected: number }[];
  synced: boolean;
  accounts: Account[];
  models: Model[];
  tickets: { id: string; task: Task; floor: Tier; tier?: Tier; running?: Assignment }[];
  history: {
    id: string;
    date: string;
    machine: string;
    account: string;
    model: string;
    units: number;
    cents: number;
  }[];
}
export function health(a: Account) {
  if (!a.enabled) return "Off";
  if (!a.linked) return "Unlinked";
  if (!a.verified) return "Sign-in expired";
  if (a.remaining <= 0) return "Exhausted";
  if (a.remaining < a.floor) return "Below reserve";
  return "Ready";
}
export function summary(f: Fleet) {
  return f.accounts.map((a) => ({
    name: a.id,
    available:
      health(a) === "Ready" && f.models.some((m) => m.account === a.id && m.enabled && !m.paid),
    remaining: a.remaining,
    status: health(a),
  }));
}
export function route(f: Fleet, q: Request) {
  const machine = f.machines.find((m) => m.id === q.machine);
  const ticket = f.tickets.find((t) => t.id === q.ticket);
  if (
    !machine ||
    (q.ticket !== undefined && !ticket) ||
    !tasks.includes(q.task) ||
    (q.tier !== undefined && !tiers.includes(q.tier))
  )
    throw Error("Invalid simulation");
  const task = ticket?.task ?? q.task;
  const tier =
    tiers[
      Math.max(
        tiers.indexOf(ticket?.floor ?? tiers[0]),
        tiers.indexOf(q.tier ?? ticket?.tier ?? tiers[tasks.indexOf(task)]!),
      )
    ]!;
  if (ticket?.running) return { tier, assignment: ticket.running, reason: "Running · pinned" };
  const choices = f.models
    .filter((m) => {
      const a = f.accounts.find((item) => item.id === m.account);
      if (
        !a ||
        !m.enabled ||
        !a.enabled ||
        !a.linked ||
        !a.verified ||
        m.tier !== tier ||
        m.context < machine.context
      )
        return false;
      if (!a.allowed.includes(machine.id) || (a.owner !== machine.id && !a.shared)) return false;
      return m.paid ? machine.overflow : a.remaining > 0 && a.remaining >= a.floor;
    })
    .sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
  const included = choices.filter((m) => !m.paid);
  const pool = included.length ? included : choices;
  const index =
    machine.level === "High"
      ? 0
      : machine.level === "Low"
        ? pool.length - 1
        : Math.floor((pool.length - 1) / 2);
  const model = pool[index];
  const assignment: Assignment | null = model
    ? {
        machine: machine.id,
        account: model.account,
        model: model.id,
        billing: model.paid ? "Paid" : "Included",
      }
    : null;
  return { tier, assignment, reason: model ? "New work" : "No eligible model" };
}
export function simulate(f: Fleet, q: Request) {
  if (q.machine !== "All") return [route(f, q)];
  const pinned = f.tickets.find((t) => t.id === q.ticket)?.running;
  return f.machines
    .filter((m) => !pinned || m.id === pinned.machine)
    .map((m) => route(f, { ...q, machine: m.id }));
}

export const posts = {
  "/api/model-context": "context",
  "/api/models": "models",
  "/api/models/classify": "classify",
  "/api/providers/appearance": "appearance",
  "/api/providers/link": "link",
  "/api/providers/power": "power",
  "/api/providers/refresh": "refresh",
  "/api/providers/share": "share",
  "/api/providers/sign-in": "sign-in",
  "/api/spend": "spend",
} as const;
export type Operation = (typeof posts)[keyof typeof posts];
export interface ProviderPort {
  read: () => Fleet;
  subscribe: (change: () => void) => () => void;
  send: (operation: Operation, input: Record<string, unknown>, requestId: string) => Promise<void>;
}
