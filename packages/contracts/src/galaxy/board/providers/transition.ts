import { colors, levels, tasks, tiers, type Fleet, type Operation } from "./index.ts";

function choice<T>(options: readonly T[], value: unknown) {
  const found = options.find((option) => option === value);
  if (found === undefined) throw Error("Invalid choice");
  return found;
}
function integer(value: unknown, max: number) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max)
    throw Error("Invalid number");
  return value;
}
export function transition(state: Fleet, op: Operation, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("Invalid command");
  const data = input as Record<string, unknown>;
  if (data.revision !== state.revision) throw Error("Settings changed. Reload and retry.");
  function fields(...allowed: string[]) {
    if (Object.keys(data).some((k) => k !== "revision" && !allowed.includes(k)))
      throw Error("Unexpected field");
  }
  const next = structuredClone(state);
  next.revision++;
  const machine = next.machines.find((m) => m.id === data.machine);
  const flag = () => choice([true, false], data.enabled);
  switch (op) {
    case "models": {
      fields("model", "enabled", "rank", "tier");
      const m = next.models.find((item) => item.id === data.model);
      if (!m) throw Error("Unknown model");
      if (data.enabled !== undefined) m.enabled = flag();
      else if (data.rank !== undefined) m.rank = integer(data.rank, 999);
      else m.tier = choice(tiers, data.tier);
      break;
    }
    case "classify": {
      fields("ticket", "task", "tier");
      const t = next.tickets.find((item) => item.id === data.ticket);
      if (!t || t.running || "task" in data === "tier" in data)
        throw Error("Choose one override on queued work");
      if ("task" in data) t.task = choice(tasks, data.task);
      else if (data.tier === null) delete t.tier;
      else {
        const tier = choice(tiers, data.tier);
        if (tiers.indexOf(tier) < tiers.indexOf(t.floor)) throw Error("Below ticket fuel floor");
        t.tier = tier;
      }
      break;
    }
    case "spend": {
      fields("machine", "level", "synced", "overflow");
      if (!machine) throw Error("Unknown machine");
      if (data.synced !== undefined) next.synced = choice([true, false], data.synced);
      if (data.overflow !== undefined) machine.overflow = choice([true, false], data.overflow);
      if (data.level !== undefined) machine.level = choice(levels, data.level);
      if (next.synced) for (const m of next.machines) m.level = machine.level;
      break;
    }
    case "context": {
      fields("machine", "action", "context");
      if (!machine) throw Error("Unknown machine");
      switch (choice(["probe", "save", "sync"], data.action)) {
        case "probe":
          machine.context = machine.detected;
          break;
        case "save":
          machine.context = integer(data.context, 1000000);
          break;
        case "sync":
          for (const m of next.machines) m.context = machine.context;
      }
      break;
    }
    default: {
      const a = next.accounts.find((item) => item.id === data.account);
      if (!a) throw Error("Unknown account");
      switch (op) {
        case "appearance":
          fields("account", "color");
          a.color = choice(colors, data.color);
          break;
        case "power":
          fields("account", "enabled");
          a.enabled = flag();
          break;
        case "link":
          fields("account", "enabled");
          a.linked = flag();
          if (!a.linked) {
            a.verified = false;
            a.shared = false;
          }
          break;
        case "share":
          fields("account", "enabled");
          if (flag() && (!a.linked || !a.verified)) throw Error("Verify account first");
          a.shared = flag();
          break;
        case "sign-in":
          fields("account");
          if (!a.linked) throw Error("Link account first");
          a.verified = true;
          break;
        case "refresh":
          fields("account");
          if (!a.linked || !a.verified) throw Error("Verify account first");
          a.remaining = 100;
          break;
        default:
          throw Error("Unknown operation");
      }
    }
  }
  return next;
}
