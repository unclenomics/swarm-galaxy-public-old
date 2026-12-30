import {
  tiers,
  colors,
  type Fleet,
  type ProviderPort,
} from "../../../../../../../packages/contracts/src/galaxy/board/providers/index.ts";
import { transition } from "../../../../../../../packages/contracts/src/galaxy/board/providers/transition.ts";

export function sample(): Fleet {
  const accounts = ["Nova", "Echo", "Orbit"].map((id, i) => ({
    id,
    owner: "Studio",
    allowed: i === 2 ? ["Studio"] : ["Studio", "Deck"],
    linked: true,
    verified: true,
    enabled: true,
    shared: i === 1,
    remaining: [74, 42, 18][i]!,
    floor: 10,
    color: colors[i]!,
  }));
  return {
    revision: 1,
    synced: false,
    accounts,
    machines: [
      { id: "Studio", level: "High", overflow: false, context: 32, detected: 64 },
      { id: "Deck", level: "Low", overflow: false, context: 16, detected: 32 },
    ],
    models: tiers.flatMap((tier) =>
      [...accounts, accounts[0]!].map(({ id }, i) => ({
        id: id + " " + tier + (i === 3 ? " Flex" : ""),
        account: id,
        tier,
        rank: i + 1,
        enabled: true,
        paid: i === 3,
        context: [128, 64, 32, 128][i]!,
      })),
    ),
    tickets: [
      { id: "QA-1", task: "Build", floor: "Pro" },
      { id: "QA-2", task: "Draft", floor: "Core" },
      {
        id: "QA-4",
        task: "Build",
        floor: "Pro",
        running: { machine: "Studio", account: "Nova", model: "Nova Pro", billing: "Included" },
      },
    ],
    history: [
      {
        id: "usage-1",
        date: "2026-05-03",
        machine: "Studio",
        account: "Nova",
        model: "Nova Pro",
        units: 26,
        cents: 0,
      },
      {
        id: "usage-2",
        date: "2026-05-02",
        machine: "Deck",
        account: "Echo",
        model: "Echo Core",
        units: 58,
        cents: 0,
      },
      {
        id: "usage-3",
        date: "2026-05-01",
        machine: "Studio",
        account: "Nova",
        model: "Nova Expert Flex",
        units: 12,
        cents: 84,
      },
    ],
  };
}
export function simulation(): ProviderPort {
  let state = sample();
  const listeners = new Set<() => void>();
  return {
    read: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async send(op, input) {
      state = transition(state, op, input);
      for (const fn of listeners) fn();
    },
  };
}
