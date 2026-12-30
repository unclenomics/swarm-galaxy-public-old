import * as Schema from "effect/Schema";
import { BoardSnapshot } from "@t3tools/contracts/galaxy/boardLink";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

const decodeSnapshot = Schema.decodeUnknownEffect(BoardSnapshot);
const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
const failure = (status: number) => HttpServerResponse.empty({ status, headers });

// Fixed PC1 reads only. Refresh and sync mutate state despite their legacy GET method.
// Never pass a client-supplied path, session, headers or arbitrary query to the board.
const reads = new Map<string, readonly string[]>([
  ["snapshot", []],
  ["api/health", []],
  ["api/chat", ["task", "thread"]],
  ["api/chat/desktop-address", []],
  [
    "api/ge-preview",
    ["ticket", "computer", "slot", "method", "model", "provider", "target", "extra"],
  ],
  ["api/ge-preview/computers", []],
  ["api/ge-preview/handoffs", ["ticket", "thread", "environment", "limit"]],
]);

export const boardAuthority = Config.String("SWARM_GALAXY_BOARD_ROLE").pipe(
  Config.withDefault(""),
  Config.map((role) => role === "authority"),
);

export const readBoardLink = Effect.fn("readBoardLink")(function* (
  authority: boolean,
  origin: string,
  method: string,
  path: string,
  params: URLSearchParams,
) {
  if (!authority || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname))
    return failure(404);
  if (method !== "GET") return failure(405);
  const keys = reads.get(path);
  if (!keys) return failure(404);
  const url = new URL(path === "snapshot" ? "/api/todo-all" : "/" + path, origin);
  for (const key of keys) {
    const value = params.get(key);
    if (value !== null) url.searchParams.set(key, value);
  }
  const client = yield* HttpClient.HttpClient;
  return yield* Effect.gen(function* () {
    const response = yield* client.get(url.href);
    if (response.status !== 200) return failure(response.status >= 400 ? response.status : 502);
    const data = yield* response.json;
    const result = path === "snapshot" ? yield* decodeSnapshot(data) : data;
    return HttpServerResponse.jsonUnsafe(result, { headers });
  }).pipe(
    Effect.timeout("6 seconds"),
    Effect.orElseSucceed(() => failure(502)),
    Effect.scoped,
  );
});
