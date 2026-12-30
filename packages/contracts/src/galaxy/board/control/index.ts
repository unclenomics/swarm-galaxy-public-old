export const modes = ["Both", "Unity", "Headless", "Off"] as const;
export type Mode = (typeof modes)[number];
export interface Worker {
  thread: string;
  task: string;
  name: string;
  paused: boolean;
  provider: string;
  progress: number;
}
export interface Seat {
  id: string;
  mode: Mode;
  workers: Worker[];
  capacity: number;
}
export interface Machine {
  id: string;
  name: string;
  online: boolean;
  cpu: number;
  memory: number;
  seats: Seat[];
  visitors: string[];
}
export interface Job {
  id: string;
  project: string;
  title: string;
  kind: "Unity" | "Headless";
}
export interface Room {
  revision: number;
  gravity: boolean;
  machines: Machine[];
  jobs: Job[];
  providers: { name: string; available: boolean; remaining: number }[];
}
export type Action =
  | { operation: "pause" | "resume"; seat: string; thread: string }
  | { operation: "slot-types"; seat: string; mode: Mode }
  | { operation: "gravity"; enabled: boolean }
  | {
      operation: "launch" | "launch-auto" | "quickstart";
      seat: string;
      task: string;
      provider: string;
    };
export function available(machine: Machine, seat: Seat, job: Job) {
  return (
    machine.online &&
    seat.workers.length < seat.capacity &&
    (seat.mode === "Both" || seat.mode === job.kind)
  );
}
export function candidates(room: Room, job: Job) {
  const machines = room.gravity ? room.machines.toSorted((a, b) => a.cpu - b.cpu) : room.machines;
  return machines
    .flatMap((machine) => machine.seats.filter((seat) => available(machine, seat, job)))
    .sort((a, b) => a.workers.length - b.workers.length);
}
export interface ControlPort {
  read: () => Room;
  subscribe: (change: () => void) => () => void;
  send: (command: Action, revision: number, requestId: string) => Promise<void>;
  terminal: (seat: string, thread: string) => Promise<string>;
}
