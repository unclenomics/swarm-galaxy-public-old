export const controls = [
  "drive-queue",
  "find",
  "wake",
  "film",
  "qa",
  "shot",
  "pull",
  "suspend",
  "dock",
  "minimize",
  "dictation",
  "mascot",
  "phone",
] as const;
export type Control = (typeof controls)[number];
export interface BoardDeviceCommand {
  feature: "devices";
  operation: Control;
  requestId: string;
  input: { revision: number };
}
export interface DeviceState {
  revision: number;
  suspended: boolean;
  docked: boolean;
  minimized: boolean;
  dictating: boolean;
  mascot: boolean;
  phone: boolean;
  filming: boolean;
  queue: number;
  capture: number | null;
  message: string;
}
export interface DevicePort {
  read(): DeviceState;
  subscribe(listener: () => void): () => void;
  send(action: Control, revision: number): Promise<void>;
}
export function initialDevices(): DeviceState {
  return {
    revision: 0,
    suspended: false,
    docked: false,
    minimized: false,
    dictating: false,
    mascot: true,
    phone: false,
    filming: false,
    queue: 0,
    capture: null,
    message: "Ready",
  };
}
export function parseControl(value: unknown): Control {
  const action = controls.find((key) => key === value);
  if (!action) throw new Error("Unknown device control");
  return action;
}
export function transition(
  state: DeviceState,
  action: Control,
  revision: number,
  now: number,
): DeviceState {
  if (revision !== state.revision) throw new Error("Device state changed. Try again.");
  if (state.suspended && action !== "wake" && action !== "find")
    throw new Error("Wake the Deck first.");
  const next = { ...state, revision: revision + 1 };
  switch (action) {
    case "suspend":
      next.suspended = true;
      next.dictating = next.filming = false;
      next.message = "Deck suspended";
      break;
    case "wake":
      next.suspended = next.minimized = false;
      next.message = "Deck awake";
      break;
    case "drive-queue":
      next.queue++;
      next.message = "Drive queued";
      break;
    case "find":
      next.message = "Locator ping sent";
      break;
    case "film":
      next.filming = !state.filming;
      next.message = next.filming ? "Recording started" : "Recording stopped";
      break;
    case "qa":
      next.message = state.docked ? "Docked · display connected" : "Handheld · display connected";
      break;
    case "shot":
      next.capture = now;
      next.message = "Snapshot saved";
      break;
    case "pull":
      if (!state.capture) throw new Error("Take a snapshot first.");
      next.message = "Snapshot retrieved";
      break;
    case "dock":
      next.docked = !state.docked;
      next.message = next.docked ? "Dock connected" : "Handheld";
      break;
    case "minimize":
      next.minimized = !state.minimized;
      next.message = next.minimized ? "Deck minimized" : "Deck restored";
      break;
    case "dictation":
      next.dictating = !state.dictating;
      next.message = next.dictating
        ? "Listening to sample speech"
        : "Sample transcript · Open my playlist";
      break;
    case "mascot":
    case "phone":
      next[action] = !state[action];
      next.message =
        action === "phone"
          ? next.phone
            ? "Phone connected"
            : "Phone disconnected"
          : next.mascot
            ? "Mascot visible"
            : "Mascot hidden";
      break;
  }
  return next;
}
