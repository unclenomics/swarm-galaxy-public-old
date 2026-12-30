import { candidates, modes, type Room, type Mode } from "./index.ts";
export function transition(current: Room, operation: string, input: unknown) {
  if (
    !["pause", "resume", "launch", "launch-auto", "quickstart", "slot-types", "gravity"].includes(
      operation,
    )
  )
    throw Error("Unknown operation");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("Invalid control");
  const fields = input as Record<string, unknown>;
  const room = structuredClone(current);
  if (fields.revision !== room.revision) throw Error("Room changed. Check the seat again.");
  let ticket = "";
  let text = operation;
  if (operation === "gravity") {
    if (typeof fields.enabled !== "boolean") throw Error("Invalid gravity setting");
    room.gravity = fields.enabled;
    text += room.gravity ? " on" : " off";
  } else {
    const job = room.jobs.find((item) => item.id === fields.task);
    const automatic = operation === "launch-auto" || operation === "quickstart";
    const seatId = automatic && job ? candidates(room, job)[0]?.id : fields.seat;
    const machine = room.machines.find((m) => m.seats.some((s) => s.id === seatId));
    const seat = machine?.seats.find((s) => s.id === seatId);
    if (!machine?.online || !seat) throw Error("Seat unavailable");
    text += " " + seat.id;
    if (operation === "slot-types") {
      if (!modes.includes(fields.mode as Mode)) throw Error("Invalid mode");
      seat.mode = fields.mode as Mode;
      text += " " + seat.mode;
    } else if (operation === "pause" || operation === "resume") {
      const worker = seat.workers.find((w) => w.thread === fields.thread);
      if (!worker || worker.paused === (operation === "pause")) throw Error("Worker changed");
      worker.paused = operation === "pause";
      ticket = worker.task;
    } else {
      if (!job || !candidates(room, job).includes(seat)) throw Error("Cannot lease seat");
      const provider = room.providers.find((p) => p.name === fields.provider && p.available);
      if (!provider) throw Error("Provider unavailable");
      if (room.machines.some((m) => m.seats.some((s) => s.workers.some((w) => w.task === job.id))))
        throw Error("Already leased");
      ticket = job.id;
      room.jobs = room.jobs.filter((j) => j.id !== ticket);
      seat.workers.push({
        thread: "simulation-" + (room.revision + 1),
        name: job.title,
        provider: provider.name,
        task: ticket,
        paused: false,
        progress: 0,
      });
    }
  }
  room.revision++;

  return { room, ticket, text };
}
