import { createHash, verify, createPublicKey } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  steps,
  advance,
  channel,
  targets,
  type Artifact,
  type Channel,
  type Target,
} from "../../../../../../packages/contracts/src/galaxy/board/delivery/index.ts";
import type { BoardMutation, BoardSession } from "../writer.ts";

export function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}
export function manifest(target: Target, item: Artifact) {
  return [target, item.serial, item.digest, item.size].join(" ");
}

// Provisioned by the isolated host. A board command cannot supply a trust root or a path.
export function initialize(
  db: DatabaseSync,
  keys: Record<Target, string>,
  baseline: Record<Target, Artifact>,
) {
  const pins = targets.map((t) => createPublicKey(keys[t]));
  if (pins.some((key) => key.asymmetricKeyType !== "rsa") || pins[0]!.equals(pins[1]!))
    throw Error("Separate RSA keys required");
  db.exec(`CREATE TABLE IF NOT EXISTS delivery(target TEXT PRIMARY KEY,pin TEXT,body TEXT);
 CREATE TABLE IF NOT EXISTS delivery_files(target TEXT,digest TEXT,bytes BLOB,PRIMARY KEY(target,digest));
 CREATE TABLE IF NOT EXISTS delivery_offers(target TEXT,serial INTEGER,offer TEXT,PRIMARY KEY(target,serial))`);
  for (const t of targets)
    db.prepare("INSERT OR IGNORE INTO delivery VALUES(?,?,?)").run(
      t,
      keys[t],
      JSON.stringify(channel(t, baseline[t])),
    );
}
function read(db: DatabaseSync, t: Target) {
  if (!targets.includes(t)) throw Error("Unknown platform");
  const row = db.prepare("SELECT * FROM delivery WHERE target=?").get(t);
  if (!row) throw Error("Channel not configured");
  return { state: JSON.parse(String(row.body)) as Channel, pin: String(row.pin) };
}
export function inspect(db: DatabaseSync, session: BoardSession, t: Target) {
  if (
    !session.authority ||
    !session.paired ||
    !session.actor ||
    !session.grants.has("delivery/read")
  )
    throw Error("Access denied");
  return read(db, t).state;
}
// Local builder and signer provide bytes independently of UI approval.
export function archive(db: DatabaseSync, t: Target, bytes: Uint8Array) {
  read(db, t);
  db.prepare("INSERT OR IGNORE INTO delivery_files VALUES(?,?,?)").run(t, digest(bytes), bytes);
}
export function stage(db: DatabaseSync, t: Target, serial: number, offer: string) {
  if (serial <= read(db, t).state.active.serial) throw Error("Stale update");
  db.prepare("INSERT OR REPLACE INTO delivery_offers VALUES(?,?,?)").run(t, serial, offer);
}
export function validate(t: Target, item: Artifact, pin: string, offer: string, bytes: Uint8Array) {
  const [line, sig, ...extra] = offer.trimEnd().split(/\r?\n/);
  if (
    !line ||
    !sig ||
    extra.length ||
    line !== manifest(t, item) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(sig) ||
    !verify("sha256", Buffer.from(line), pin, Buffer.from(sig, "base64"))
  )
    throw Error("Untrusted manifest");
  if (bytes.length !== item.size || digest(bytes) !== item.digest) throw Error("Artifact changed");
  const data = Buffer.from(bytes);
  if (
    t === "windows-x64"
      ? data.readUInt32LE(0) !== 0x04034b50
      : data.readUInt32BE(0) !== 0x7f454c46 ||
        data[4] !== 2 ||
        data[5] !== 1 ||
        data.readUInt16LE(18) !== 62
  )
    throw Error("Wrong payload platform");
}
export function payload(db: DatabaseSync, t: Target, item: Artifact) {
  const { pin } = read(db, t);
  const bytes = db
    .prepare("SELECT bytes FROM delivery_files WHERE target=? AND digest=?")
    .get(t, item.digest)?.bytes;
  const offer = db
    .prepare("SELECT offer FROM delivery_offers WHERE target=? AND serial=?")
    .get(t, item.serial)?.offer;
  if (!(bytes instanceof Uint8Array) || typeof offer !== "string")
    throw Error("Missing archive or signature");
  validate(t, item, pin, offer, bytes);
  return bytes;
}

// An isolated publisher only changes the local pointer. No remote publisher is registered.
export function operations(unavailable: () => boolean = () => false): BoardMutation[] {
  return steps.map((operation) => ({
    feature: "delivery",
    operation,
    apply(db, input) {
      const t = (input as { target: Target }).target;
      const { state } = read(db, t);
      const publishing = operation === "publish" || operation === "retry";
      if ((operation === "verify" || publishing) && state.candidate)
        payload(db, t, state.candidate);
      const next = advance(state, operation, input, publishing && unavailable());

      db.prepare("UPDATE delivery SET body=? WHERE target=?").run(JSON.stringify(next), t);
      return { ticket: "delivery", text: t + " " + next.history[0] };
    },
  }));
}
export default operations();
