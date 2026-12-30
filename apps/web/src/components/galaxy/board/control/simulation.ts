import type {
  ControlPort,
  Machine,
  Room,
} from "../../../../../../../packages/contracts/src/galaxy/board/control/index";
import { transition } from "../../../../../../../packages/contracts/src/galaxy/board/control/transition.ts";

function machine(name: string, id: string, count: number, online: boolean): Machine {
  return {
    name,
    id,
    online,
    cpu: online ? count * 6 : 0,
    memory: online ? count * 7 : 0,
    visitors: id === "L" ? ["Scout"] : [],
    seats: Array.from({ length: count }, (_, i) => ({
      id: id + (i + 1),
      capacity: 1,
      workers: [],
      mode: i < 3 ? "Both" : "Headless",
    })),
  };
}
export function sample(): Room {
  const desktop = machine("Desktop", "D", 8, true);
  desktop.seats[0]!.workers.push({
    thread: "demo",
    task: "QA-1",
    name: "Check navigation",
    paused: false,
    provider: "Nova",
    progress: 27,
  });
  return {
    revision: 1,
    gravity: false,
    machines: [desktop, machine("Laptop", "L", 6, true), machine("Deck", "SD", 3, false)],
    jobs: [
      { id: "QA-2", project: "Atlas", title: "Check layout", kind: "Headless" },
      { id: "QA-3", project: "Comet", title: "Light the sky", kind: "Unity" },
    ],
    providers: [
      { name: "Nova", remaining: 82, available: true },
      { name: "Echo", remaining: 44, available: false },
    ],
  };
}
export function simulation(): ControlPort {
  let state = sample();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined;
  function publish() {
    for (const listener of listeners) listener();
  }
  return {
    read: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (!timer)
        timer = setInterval(() => {
          const next = structuredClone(state);
          for (const machine of next.machines)
            for (const seat of machine.seats)
              for (const worker of seat.workers)
                if (!worker.paused) worker.progress = Math.min(99, worker.progress + 1);
          state = next;
          publish();
        }, 1500);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          clearInterval(timer);
          timer = undefined;
        }
      };
    },
    async send({ operation, ...fields }, revision) {
      state = transition(state, operation, { ...fields, revision }).room;
      publish();
    },
    async terminal(id, thread) {
      const worker = state.machines
        .flatMap((m) => m.seats)
        .find((s) => s.id === id)
        ?.workers.find((w) => w.thread === thread);
      if (!worker) throw Error("Unlinked");
      return worker.task + " · Simulation · " + (worker.paused ? "Paused" : "Running");
    },
  };
}
