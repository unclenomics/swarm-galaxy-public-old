import { useState } from "react";
import type { Panel, PanelProps } from "../BoardShell";
import {
  advance,
  channel,
  targets,
  type Step,
  type Channel,
  type Target,
} from "../../../../../../../packages/contracts/src/galaxy/board/delivery/index";
import "./style.css";

const revisions = ["a74bd20c", "19e405dd"].map((s) => s.repeat(5));
const sample = (target: Target) =>
  channel(target, {
    revision: "0".repeat(40),
    serial: target === "windows-x64" ? 12 : 1,
    digest: "5feceb66ffc86f38d952786c6d696c79c2dbc239dd4e91b46729d73a27fb57e9",
    size: 1,
  });
const previews = { "windows-x64": sample("windows-x64"), "linux-x64": sample("linux-x64") };
const labels = { "windows-x64": "Windows", "linux-x64": "Steam Deck" };
const builds = new Map<string, Uint8Array>();
const encode = (text: string) => new TextEncoder().encode(text);
async function hash(data: Uint8Array<ArrayBuffer>) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
function View({ notify }: PanelProps) {
  const [target, choose] = useState<Target>("windows-x64");
  const [revision, pick] = useState(revisions[0]!);
  const [channels, refresh] = useState({ ...previews });
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState(false);
  const state = channels[target];
  const { active, candidate, phase, previous, scheduled } = state;
  async function run(step: Step) {
    setBusy(true);
    try {
      const args = {
        target,
        version: state.version,
        revision: scheduled ?? revision,
        digest: candidate?.digest,
        serial: candidate?.serial,
        size: 0,
      };
      const fixture =
        location.origin === "https://preview.invalid"
          ? (
              window as Window & {
                portableFixture?: (step: Step, args: unknown, fail: boolean) => Promise<Channel>;
              }
            ).portableFixture
          : undefined;
      if (!fixture && step === "build") {
        const bytes = encode(target + " " + args.revision);
        args.digest = await hash(bytes);
        args.size = bytes.length;
        builds.set(args.digest, bytes);
      }
      if (step === "rollback" && previous) args.digest = previous.digest;
      if (!fixture && candidate && ["verify", "publish", "retry"].includes(step)) {
        const bytes = builds.get(candidate.digest) ?? encode("0");
        if ((await hash(new Uint8Array(bytes))) !== candidate.digest)
          throw Error("Test artifact changed");
      }
      const next = fixture
        ? await fixture(step, args, fail)
        : advance(previews[target], step, args, step === "publish" && fail);
      previews[target] = next;
      refresh({ ...previews });
      if (step === "publish") setFail(false);
      notify(
        next.phase === "failed"
          ? "Test publisher offline. The active update is unchanged."
          : labels[target] + " · " + next.history[0],
      );
    } catch (error) {
      notify(String(error));
      refresh({ ...previews });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="sg-delivery">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Portable updates</h2>
        <span className="rounded bg-muted px-3 py-1">Private simulation · No uploads</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {targets.map((t) => (
          <button key={t} aria-pressed={target === t} onClick={() => choose(t)}>
            {labels[t]} · Update {channels[t].active.serial}
          </button>
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <fieldset disabled={busy}>
          <legend>Build from dev</legend>
          <label>
            Git history
            <select
              disabled={!!candidate || !!scheduled}
              value={scheduled ?? revision}
              onChange={(e) => pick(e.target.value)}
            >
              {revisions.map((r, i) => (
                <option key={r} value={r}>
                  {r.slice(0, 8)} · {i ? "Earlier revision" : "Latest revision"}
                </option>
              ))}
            </select>
          </label>
          <p>
            {target === "windows-x64"
              ? "Tray · Apply on next launch"
              : "Deck timer · Check every 15 minutes"}
          </p>
          {!candidate && (
            <div className="flex flex-wrap gap-2">
              <button onClick={() => run("build")}>
                {scheduled ? "Run scheduled build" : "Build"}
              </button>
              {!scheduled && <button onClick={() => run("schedule")}>Schedule next run</button>}
            </div>
          )}
          {scheduled && <p>Queued · {scheduled.slice(0, 8)}</p>}
          {(candidate || scheduled) && (
            <button onClick={() => run("cancel")}>Discard pending work</button>
          )}
        </fieldset>
        <fieldset disabled={busy}>
          <legend>Publish</legend>
          <p>
            Active · Update {active.serial} · {active.revision.slice(0, 8)}
          </p>
          {candidate ? (
            <>
              <strong>
                Update {candidate.serial} · {phase}
              </strong>
              <details>
                <summary>Test artifact · {candidate.size} bytes</summary>
                <code className="break-all">SHA-256 {candidate.digest}</code>
              </details>
              {phase === "built" && <button onClick={() => run("verify")}>Verify artifact</button>}
              {phase === "verified" && (
                <button onClick={() => run("approve")}>Approve update {candidate.serial}</button>
              )}
              {phase === "approved" && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={fail}
                      onChange={(e) => setFail(e.target.checked)}
                    />{" "}
                    Simulate publisher outage
                  </label>
                  <button onClick={() => run("publish")}>Publish to fixture</button>
                </>
              )}
              {phase === "failed" && (
                <button onClick={() => run("retry")}>Retry publication</button>
              )}
            </>
          ) : previous && !scheduled ? (
            <button onClick={() => run("rollback")}>
              Prepare rollback to {previous.revision.slice(0, 8)}
            </button>
          ) : (
            <p>Build and verify a candidate before approval.</p>
          )}
        </fieldset>
      </div>
      <h3 className="font-semibold">Release log</h3>
      {state.history.length ? (
        <ol>
          {state.history.map((line) => (
            <li className="border-t py-2 font-mono" key={line}>
              {line}
            </li>
          ))}
        </ol>
      ) : (
        <p>No activity in this session.</p>
      )}
    </section>
  );
}
export default { id: "delivery", order: 50, title: "Build & Publish", View } satisfies Panel;
