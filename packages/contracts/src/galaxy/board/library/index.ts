export const stages = ["Idea", "Planned", "In production", "In review", "Approved"] as const;
export const statuses = ["Draft", "Approved", "Changes", "Rejected", "Published"] as const;
export type Story = {
  id: string;
  title: string;
  game: string;
  brief: string;
  outcome: string;
  stage: (typeof stages)[number];
  clips: string[];
  ticket?: string;
};
export type Clip = {
  id: string;
  title: string;
  game: string;
  status: (typeof statuses)[number];
  note: string;
  availability: "Archived" | "Ready" | "Missing";
};
export type Collection = { revision: number; stories: Story[]; clips: Clip[] };
export const actions = ["save", "convert", "remove", "status"] as const;
export type Change =
  | { operation: "save"; story: Story }
  | { operation: "convert" | "remove"; id: string }
  | { operation: "status"; id: string; status: Clip["status"]; note: string };
export interface LibraryPort {
  read(): Promise<Collection>;
  send(change: Change, revision: number, requestId: string): Promise<void>;
  restore(handle: string): Promise<void>;
  play(handle: string): Promise<Blob>;
}
