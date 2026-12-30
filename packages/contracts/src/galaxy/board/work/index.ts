export type Ticket = {
  id: string;
  game: string;
  title: string;
  body: string;
  done_when: string;
  grp: string;
  depends: string[];
  state: string;
  owner: string;
  priority: number;
  sprint: number;
  pos: number;
  inactive: string;
  version: string;
  blockers: string[];
  chat: string;
  attachments: string[];
};
export interface WorkList {
  tickets: Ticket[];
  groups: { id: string; game: string; name: string; priority: number }[];
  sprints: { id: number; name: string; state: string }[];
  history: { ticket: string; at: string; who: string; action: string; text: string }[];
}
export const actions = [
  "cleanup",
  "spawn",
  "create",
  "edit",
  "move",
  "claim",
  "release",
  "delete",
  "restore",
  "launch",
  "group",
  "sprint",
  "attach",
] as const;
export type Action = (typeof actions)[number];
export interface WorkClient {
  read(): Promise<WorkList>;
  send(operation: Action, input: Record<string, unknown>, requestId: string): Promise<void>;
  openChat(thread: string): void;
}
