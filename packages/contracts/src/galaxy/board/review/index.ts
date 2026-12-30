export type Stage =
  | "blocked"
  | "question"
  | "review"
  | "returned"
  | "resolved"
  | "bug"
  | "failed"
  | "queued"
  | "running"
  | "finished"
  | "cleared";
export interface Entry {
  id: string;
  title: string;
  version: number;
  stage: Stage;
  detail: string;
  owner?: string;
  targets?: string[];
  choices?: string[];
  evidence?: { id: string; label: string; archived: boolean };
  attempts?: number;
  slots?: string[];
  machine?: string;
  history: string[];
}
export type Action =
  | "complete-request"
  | "resolve"
  | "return"
  | "approve"
  | "transfer"
  | "retry"
  | "start"
  | "finish"
  | "fail"
  | "clear"
  | "restore"
  | "restart"
  | "rescan"
  | "dedupe"
  | "auto"
  | "submit"
  | "ask";
export interface Decision {
  id: string;
  version: number;
  value: string;
}
export interface ReviewPort {
  entries: readonly Entry[];
  allowed: readonly Action[];
  send(action: Action, decision: Decision): Promise<void>;
  media(id: string, version: number): Promise<Blob>;
}
