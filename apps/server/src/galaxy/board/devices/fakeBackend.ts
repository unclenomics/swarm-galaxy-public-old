import * as Effect from "effect/Effect";
import * as NodeZlib from "node:zlib";
import type {
  DeckBackend,
  DeckBackendResult,
} from "../../../../../../packages/contracts/src/galaxy/board/devices/index.ts";

export type FakeDeckScenario =
  | "online"
  | "offline"
  | "slow"
  | "wakes-mid-job"
  | "no-screenshot"
  | "heartbeat-fails";

export interface FakeDeckBackendCall {
  readonly method: string;
  readonly args: readonly unknown[];
  readonly at: number;
}

export interface FakeDeckBackend extends DeckBackend {
  readonly scenario: FakeDeckScenario;
  calls(): readonly FakeDeckBackendCall[];
  setOnline(online: boolean): void;
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

let cachedFixturePng: Uint8Array | null = null;

export function createFixturePng(width = 1280, height = 800): Uint8Array {
  if (width === 1280 && height === 800 && cachedFixturePng) return cachedFixturePng;
  const stride = 1 + width * 3;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const idx = row + 1 + x * 3;
      let r = 16;
      let g = 22;
      let b = 35;
      if (y < 76) {
        r = 22;
        g = 34;
        b = 54;
        if (y >= 72) {
          r = 56;
          g = 189;
          b = 248;
        } else if (x >= 44 && x < 260 && y >= 24 && y < 48) {
          r = 139;
          g = 223;
          b = 255;
        } else if (x >= width - 190 && x < width - 44 && y >= 22 && y < 50) {
          r = 255;
          g = 219;
          b = 138;
        }
      } else if (y >= 112 && y < 736) {
        const leftCard = x >= 44 && x < 616;
        const rightCard = x >= 664 && x < 1236;
        if (leftCard || rightCard) {
          const border =
            y < 115 ||
            y >= 733 ||
            (leftCard && (x < 47 || x >= 613)) ||
            (rightCard && (x < 667 || x >= 1233));
          if (border) {
            r = 83;
            g = 104;
            b = 134;
          } else {
            r = 25;
            g = 36;
            b = 55;
            if (leftCard && y >= 170 && y < 420 && x >= 88 && x < 572) {
              const bar = Math.floor((x - 88) / 28);
              const barTop = 390 - ((bar * 37 + 60) % 180);
              if ((x - 88) % 28 < 18 && y >= barTop) {
                r = 131;
                g = 220;
                b = 255;
              }
            }
            if (rightCard && y >= 170 && y < 680 && x >= 708 && x < 1192) {
              const stripe = (y - 170) % 86;
              if (stripe < 54) {
                r = 41;
                g = 57;
                b = 82;
                if (x >= 728 && x < 744 && stripe >= 18 && stripe < 36) {
                  r = 255;
                  g = 219;
                  b = 138;
                }
              }
            }
          }
        }
      }
      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idat = NodeZlib.deflateSync(raw, { level: 6 });
  const chunks = [
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const total = chunks.reduce((sum, part) => sum + part.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) {
    png.set(part, offset);
    offset += part.length;
  }
  if (width === 1280 && height === 800) cachedFixturePng = png;
  return png;
}

export function createFakeDeckBackend(
  scenario: FakeDeckScenario = "online",
  options?: { readonly delayMs?: number },
): FakeDeckBackend {
  let online = scenario === "online" || scenario === "slow" || scenario === "no-screenshot";
  const delayMs = options?.delayMs ?? (scenario === "slow" ? 220 : 0);
  const callLog: FakeDeckBackendCall[] = [];
  const snapshots = new Map<number, Uint8Array>();

  let callSeq = 0;
  const record = (method: string, args: readonly unknown[] = []) => {
    callSeq += 1;
    callLog.push({ method, args, at: callSeq });
  };
  const wait = async () => {
    if (delayMs > 0) await Effect.runPromise(Effect.sleep(delayMs));
  };

  return {
    scenario,
    calls: () => [...callLog],
    setOnline(value: boolean) {
      online = value;
    },
    isOnline: () => online,
    getSnapshotPng(at: number | null) {
      if (at === null) return null;
      return snapshots.get(at) ?? null;
    },
    async find(): Promise<DeckBackendResult> {
      record("find");
      await wait();
      return online
        ? { ok: true, online: true, message: "Locator ping sent" }
        : { ok: true, online: false, queued: true, message: "Locator ping queued" };
    },
    async wake(): Promise<DeckBackendResult> {
      record("wake");
      await wait();
      if (scenario === "heartbeat-fails") {
        online = false;
        return { ok: false, online: false, message: "Deck heartbeat failed" };
      }
      online = true;
      return { ok: true, online: true, message: "Deck awake" };
    },
    async film(enable: boolean): Promise<DeckBackendResult> {
      record("film", [enable]);
      await wait();
      if (!online) {
        return {
          ok: true,
          online: false,
          queued: true,
          message: "Film queued: starts when the Deck wakes",
        };
      }
      return {
        ok: true,
        online: true,
        message: enable ? "Recording started" : "Recording stopped",
      };
    },
    async qa(docked: boolean): Promise<DeckBackendResult> {
      record("qa", [docked]);
      await wait();
      if (!online) {
        return {
          ok: true,
          online: false,
          queued: true,
          message: "Display check queued: starts when the Deck wakes",
        };
      }
      return {
        ok: true,
        online: true,
        message: docked ? "Docked · display connected" : "Handheld · display connected",
      };
    },
    async shot(now: number): Promise<DeckBackendResult> {
      record("shot", [now]);
      await wait();
      if (!online) {
        return {
          ok: false,
          online: false,
          message: "Deck is offline. Wake the Deck before taking a snapshot.",
        };
      }
      const png = createFixturePng(1280, 800);
      snapshots.set(now, png);
      return {
        ok: true,
        online: true,
        captureAt: now,
        png,
        message: "Snapshot saved",
      };
    },
    async pull(captureAt: number | null): Promise<DeckBackendResult> {
      record("pull", [captureAt]);
      await wait();
      if (!online) {
        return { ok: false, online: false, message: "Deck is offline." };
      }
      if (captureAt === null || !snapshots.has(captureAt)) {
        return { ok: false, online: true, message: "No Steam Deck screenshot yet" };
      }
      return { ok: true, online: true, captureAt, message: "Snapshot retrieved" };
    },
    async minimize(minimized: boolean): Promise<DeckBackendResult> {
      record("minimize", [minimized]);
      await wait();
      if (!online) {
        return { ok: false, online: false, message: "Deck is offline." };
      }
      return {
        ok: true,
        online: true,
        message: minimized ? "Deck minimized" : "Deck restored",
      };
    },
    async driveQueue(queueCount: number): Promise<DeckBackendResult> {
      record("driveQueue", [queueCount]);
      await wait();
      if (!online) {
        return {
          ok: true,
          online: false,
          queued: true,
          message: "Drive queued: starts when the Deck wakes",
        };
      }
      return { ok: true, online: true, message: "Drive queued" };
    },
  };
}
