import * as NodeSqlite from "node:sqlite";
import * as NodeAssert from "node:assert/strict";
import { sample } from "../work/check.mjs";
import { createWriter } from "../writer.ts";
import operations, { bindLibrary, connectLibrary, accessMedia, readLibrary } from "./operations.ts";

export function fixture(archive = Buffer.from("private fixture")) {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  sample(db);
  const grants = new Set([
    ...operations.map((op) => "library/" + op.operation),
    "library/read",
    "library/play",
    "library/restore",
    "work/create",
  ]);
  const session = { actor: "tester", authority: true, paired: true, grants };
  const clips = ["Harbor approach", "Lost take"].map((title, i) => ({
    title,
    id: "take" + i,
    game: "demo",
    availability: i ? "Missing" : "Archived",
    status: "Draft",
    note: "",
  }));
  let restores = 0;
  let local;
  bindLibrary(db, {
    can: (actor, grant, game) => actor === "tester" && game === "demo" && grants.has(grant),
    list: () => clips,
    status: (_, actor, id, status, note) =>
      Object.assign(
        clips.find((c) => c.id === id),
        { status, note },
      ),
    restore: async () => {
      restores++;
      local = Buffer.from(archive);
      clips[0].availability = "Ready";
    },
    play: async () => new Blob([local]),
  });
  const write = createWriter(db, operations);
  const read = () => readLibrary(db, session);
  const send = (
    { operation, ...input },
    revision = read().revision,
    requestId = crypto.randomUUID(),
  ) => write(session, { operation, feature: "library", input: { ...input, revision }, requestId });
  const media = (action, id) => accessMedia(db, session, action, id);
  return {
    port: connectLibrary(db, () => session),
    db,
    read,
    send,
    media,
    session,
    restores: () => restores,
  };
}
if (import.meta.main) {
  const { port, db, read, send, media, session, restores } = fixture();
  const story = {
    game: "demo",
    id: "pilot",
    title: "Harbor",
    brief: "Show the approach",
    outcome: "Reach shore",
    stage: "Idea",
    clips: ["take0"],
  };
  const save = (story) => send({ operation: "save", story });
  NodeAssert.throws(() => save({ ...story, clips: ["../secret"] }));
  NodeAssert.throws(() => save({ ...story, game: "other" }));
  save({ ...story, ticket: "forged" });
  NodeAssert.equal(read().stories[0].ticket, undefined);
  const convert = { operation: "convert", id: "pilot" };
  session.paired = false;
  await NodeAssert.rejects(port.read(), /denied/);
  session.paired = true;
  session.grants.delete("work/create");
  await NodeAssert.rejects(port.send(convert, 1, "blocked"), /denied/);
  NodeAssert.throws(() => send(convert), /denied/);
  session.grants.add("work/create");
  NodeAssert.equal(send(convert, 1, "one"), send(convert, 1, "one"));
  NodeAssert.throws(() => send(convert), /already converted/);
  NodeAssert.throws(() => save(story));
  NodeAssert.equal(db.prepare("SELECT count(*) n FROM tickets").get().n, 1);
  NodeAssert.equal(db.prepare("SELECT id FROM tickets").get().id, read().stories[0].ticket);
  NodeAssert.throws(() => accessMedia(db, { ...session, paired: false }, "restore", "take0"));
  NodeAssert.throws(() => accessMedia(db, { ...session, actor: "guest" }, "restore", "take0"));
  session.grants.delete("library/restore");
  NodeAssert.throws(() => media("restore", "take0"), /denied/);
  session.grants.add("library/restore");
  NodeAssert.throws(() => media("restore", "take1"), /unavailable/);
  NodeAssert.throws(() => media("play", "take0"));
  NodeAssert.throws(() => media("restore", "../take0"));
  NodeAssert.equal(restores(), 0);
  await media("restore", "take0");
  NodeAssert.equal(restores(), 1);
  NodeAssert.throws(() => media("restore", "take0"));
  NodeAssert.ok((await media("play", "take0")).size);
  send({ operation: "status", id: "take0", status: "Changes", note: "Trim start" });
  NodeAssert.equal(read().clips[0].note, "Trim start");
  db.close();
  console.log(
    "PASS: attachment scope, work transaction, replay, duplicate conversion, missing media, denied restores, restore, playback and status.",
  );
}
