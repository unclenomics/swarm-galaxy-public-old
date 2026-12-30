export const metrics = {
  "Queue delay": [14, 21, 24, 18, 33, 46, 62, 51, 39, 27, 19, 12],
  Completed: [6, 7, 8, 5, 6, 4, 3, 5, 8, 9, 10, 12],
  Efficiency: [72, 74, 70, 62, 56, 44, 39, 54, 62, 75, 82, 91],
};
export const actions = ["restart", "ship", "prune"] as const;
export type Action = (typeof actions)[number];
export const names = [
  "settings",
  "width",
  "height",
  "draft",
  "release",
  "end-date",
  "refresh",
  "ticker",
  "scan",
  "request",
  "approve",
  "cancel",
  ...actions,
] as const;
export type Operation = (typeof names)[number];
export function initial() {
  return {
    width: 1400,
    height: 860,
    draft: "",
    released: "",
    floor: 5,
    expiry: "",
    refresh: 0,
    ticker: 0,
    scanned: false,
    cleaned: false,
    build: 17,
    restarts: 0,
    pending: null as null | { action: Action; approvals: number; generation: number },
    generation: 0,
    audit: [] as string[],
  };
}
export type State = ReturnType<typeof initial>;
export function required(action: Action) {
  return action === "restart" ? 2 : 1;
}
export function apply(previous: State, op: Operation, input: unknown) {
  const state = structuredClone(previous);
  const p = state.pending;
  let outcome = "Denied";
  const action = actions.find((x) => x === input);
  switch (op) {
    case "width":
    case "height": {
      const [min, max] = op === "width" ? ([800, 2400] as const) : ([500, 1400] as const);
      if (typeof input === "number" && Number.isInteger(input) && input >= min && input <= max) {
        state[op] = input;
        outcome = "Saved";
      }
      break;
    }
    case "draft":
      if (typeof input === "string" && input.trim() && input.length <= 1000) {
        state.draft = input;
        outcome = "Saved";
      }
      break;
    case "release":
      if (input === state.draft && state.draft) {
        state.released = state.draft;
        state.draft = "";
        outcome = "Simulated";
      }
      break;
    case "settings":
      if (typeof input === "number" && Number.isInteger(input) && input >= 0 && input <= 50) {
        state.floor = input;
        outcome = "Saved";
      }
      break;
    case "end-date":
      if (
        typeof input === "string" &&
        (input === "" ||
          (/^\d{4}-\d{2}-\d{2}$/.test(input) &&
            Number.isFinite(Date.parse(input)) &&
            new Date(input).toISOString().slice(0, 10) === input))
      ) {
        state.expiry = input;
        outcome = "Saved";
      }
      break;
    case "refresh":
      state.refresh++;
      outcome = "Updated";
      break;
    case "ticker":
      state.ticker++;
      outcome = "Checked";
      break;
    case "scan":
      state.scanned = true;
      outcome = "Scanned";
      break;
    case "request":
      if (action && !p && (action !== "prune" || (state.scanned && !state.cleaned))) {
        state.pending = { action, approvals: 0, generation: ++state.generation };
        outcome = "Requested " + action;
      }
      break;
    case "cancel":
      if (p && input === p.generation) {
        state.pending = null;
        outcome = "Cancelled " + p.action;
      }
      break;
    case "approve":
      if (p && input === p.generation + ":" + p.approvals && p.approvals < required(p.action)) {
        p.approvals++;
        outcome = "Approved " + p.action + " " + p.approvals + "/" + required(p.action);
      }
      break;
    case "restart":
    case "ship":
    case "prune":
      if (p && p.action === op && input === p.generation && p.approvals === required(op)) {
        if (op === "restart") state.restarts++;
        if (op === "ship") state.build++;
        if (op === "prune") state.cleaned = true;
        state.pending = null;
        outcome = "Simulated";
      }
      break;
  }
  // Never echo input, identities or key metadata in the public history.
  state.audit = [outcome + " · " + op, ...state.audit].slice(0, 40);
  return state;
}
