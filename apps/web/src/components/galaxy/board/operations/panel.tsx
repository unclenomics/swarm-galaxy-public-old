import { useState } from "react";
import type { Panel } from "../BoardShell";
import {
  actions,
  metrics,
  apply,
  initial,
  required,
  type Operation,
} from "../../../../../../../packages/contracts/src/galaxy/board/operations/index.ts";
import "./panel.css";

const views = [
  "Server Dash",
  "Analysis",
  "Controls",
  "Context",
  "Patch Notes",
  "Settings",
] as const;
function Trend() {
  const [metric, select] = useState<keyof typeof metrics>("Queue delay");
  const [count, setCount] = useState(12);
  const values = metrics[metric].slice(-count);
  const unit = metric === "Efficiency" ? "%" : metric === "Completed" ? " jobs" : " s";
  const peak = Math.max(...values);
  return (
    <article>
      <div className="ops-row">
        <h3>Performance</h3>
        <select
          aria-label="Metric"
          value={metric}
          onChange={(e) => select(e.target.value as keyof typeof metrics)}
        >
          {Object.keys(metrics).map((key) => (
            <option key={key}>{key}</option>
          ))}
        </select>
        <select
          aria-label="Period"
          value={count}
          onChange={(e) => setCount(Number(e.target.value))}
        >
          <option value="12">Last hour</option>
          <option value="6">Last 30 min</option>
        </select>
      </div>
      <div className="ops-value">
        {values.at(-1)}
        {unit}{" "}
        <small>
          Peak {peak}
          {unit}
        </small>
      </div>
      <div className="ops-bars" aria-label="Five-minute samples">
        {values.map((v, i) => (
          <div key={i} style={{ height: (100 * v) / peak + "%" }}>
            <span>{v}</span>
          </div>
        ))}
      </div>
      <div className="ops-row">
        <small>{count * 5} min ago</small>
        <small>Now</small>
      </div>
      <h3>Bottlenecks</h3>
      <p>
        Build capacity filled up 25 minutes ago. Queue delay fell from 62 to 12 seconds when a
        worker returned.
      </p>
    </article>
  );
}
function Operations() {
  const [view, choose] = useState<(typeof views)[number]>("Server Dash");
  const [state, set] = useState(initial);
  const [turn, select] = useState(0);
  const [notes, edit] = useState("Keyboard focus now stays on the selected worker.");
  const [style, format] = useState("Brief");
  const preview = (style === "Detailed" ? "Worker navigation · " : "") + notes;
  function run(op: Operation, input: unknown = null) {
    set((prev) => apply(prev, op, input));
  }
  const p = state.pending;
  const healthy = state.refresh % 2 === 1 || state.restarts > 0;
  return (
    <section className="ops">
      <div className="ops-row">
        <h2>Operations</h2>
        <strong>Simulation · Sample data only</strong>
      </div>
      <nav aria-label="Operations views">
        {views.map((v) => (
          <button key={v} aria-pressed={view === v} onClick={() => choose(v)}>
            {v}
          </button>
        ))}
      </nav>
      <div className="ops-grid">
        {view === "Server Dash" && (
          <article>
            <div className="ops-row">
              <h3>Service health</h3>
              <button onClick={() => run("refresh")}>Refresh</button>
            </div>
            {["Board", "Worker pool", "Storage"].map((name, i) => (
              <div className="ops-line" key={name}>
                {name}
                <strong className={i === 1 && !healthy ? "warn" : ""}>
                  ● {i === 1 && !healthy ? "Delayed" : "Healthy"}
                </strong>
              </div>
            ))}
            <h3>Pulse · Build {state.build}</h3>
            <p>
              8 jobs running · 2 waiting · {state.restarts}{" "}
              {state.restarts === 1 ? "restart" : "restarts"}
            </p>
            <h3>Communications</h3>
            <p>
              {state.ticker % 2
                ? "Support · The queue is clearing."
                : "Build room · Extra capacity available."}
            </p>
            <button onClick={() => run("ticker")}>Check updates</button>
          </article>
        )}
        {(view === "Server Dash" || view === "Analysis") && <Trend />}
        {view === "Analysis" && (
          <article>
            <h3>Worker activity</h3>
            {[88, 72, 48, 30].map((v, i) => (
              <div className="ops-line" key={v}>
                Worker {i + 1}
                <meter aria-label={"Worker " + (i + 1)} value={v} max={100} />
                {v}% busy
              </div>
            ))}
            <h3>Efficiency</h3>
            <p>91% of worker time went to completed jobs in the last five minutes.</p>
          </article>
        )}
        {view === "Controls" && (
          <article>
            <h3>Simulated operations</h3>
            <p>Sandbox A · Local only · No service calls or file changes</p>
            <p>
              Build {state.build} · {state.restarts} {state.restarts === 1 ? "restart" : "restarts"}{" "}
              ·{" "}
              {state.cleaned
                ? "Cache cleared"
                : state.scanned
                  ? "120 MB reclaimable"
                  : "Cache unchecked"}
            </p>
            {!p ? (
              <div className="ops-row">
                <button onClick={() => run("scan")}>Scan cache</button>
                {actions.map((action) => (
                  <button
                    key={action}
                    disabled={action === "prune" && (!state.scanned || state.cleaned)}
                    onClick={() => run("request", action)}
                  >
                    Request {action}
                  </button>
                ))}
              </div>
            ) : (
              <>
                <h3>Confirm {p.action} · Sandbox A</h3>
                <p>
                  {p.action === "restart"
                    ? "Disconnect sample workers and restart now."
                    : p.action === "ship"
                      ? "Apply sample build " + (state.build + 1) + " now."
                      : "Clear the scanned cache now. Saved work stays intact."}
                </p>
                <p>
                  {p.approvals} of {required(p.action)} approvals
                </p>
                <div className="ops-row">
                  {p.approvals < required(p.action) && (
                    <button
                      key={p.approvals}
                      onClick={() => run("approve", p.generation + ":" + p.approvals)}
                    >
                      Approve step {p.approvals + 1}
                    </button>
                  )}
                  <button onClick={() => run(p.action, p.generation)}>Run {p.action}</button>
                  <button onClick={() => run("cancel", p.generation)}>Cancel</button>
                </div>
              </>
            )}
          </article>
        )}
        {view === "Settings" && (
          <article>
            <h3>Board settings</h3>
            <p>
              The fuel floor pauses new assignments below the chosen quota. Width and height set the
              compact layout thresholds.
            </p>
            {(
              [
                ["settings", "Fuel floor (%)", state.floor, 0, 50],
                ["width", "Width (px)", state.width, 800, 2400],
                ["height", "Height (px)", state.height, 500, 1400],
                ["end-date", "Key end date", state.expiry, null, null],
              ] as const
            ).map(([op, label, value, min, max]) => (
              <form
                className="ops-line"
                key={op}
                onSubmit={(e) => {
                  e.preventDefault();
                  const field = e.currentTarget.querySelector("input")!;
                  run(op, min === null ? field.value : field.valueAsNumber);
                }}
              >
                <label>
                  {label}{" "}
                  <input
                    required={min !== null}
                    type={min === null ? "date" : "number"}
                    min={min ?? undefined}
                    max={max ?? undefined}
                    defaultValue={value}
                  />
                </label>
                <button aria-label={"Save " + label}>Save</button>
              </form>
            ))}
            <h3>Keys</h3>
            <p>Sample builder · Signed in · {state.expiry || "No end date"} · Values hidden</p>
          </article>
        )}
        {view === "Context" && (
          <article>
            <h3>Context · Keyboard navigation</h3>
            <p>Preview the instructions sent with each sample turn.</p>
            {["Inspect focus", "Verify recovery"].map((name, i) => (
              <button key={name} aria-pressed={turn === i} onClick={() => select(i)}>
                {name}
              </button>
            ))}
            <h3>
              Turn {turn + 1} · {turn ? 320 : 240} tokens
            </h3>
            <p>
              {turn
                ? "Reconnect offline and confirm the selection survives."
                : "Move between workers using the arrow keys."}
            </p>
            <details>
              <summary>Source document</summary>
              <p>
                {turn
                  ? "Recovery guide · Restore the last active worker."
                  : "Keyboard guide · Keep focus visible during updates."}
              </p>
            </details>
          </article>
        )}
        {view === "Patch Notes" && (
          <article>
            <h3>Patch Notes · Build {state.build}</h3>
            <p>{state.released || "The worker list now remembers your selection."}</p>
            <select
              aria-label="Writing style"
              value={style}
              onChange={(e) => format(e.target.value)}
            >
              <option>Brief</option>
              <option>Detailed</option>
            </select>
            <textarea
              aria-label="Draft"
              value={notes}
              maxLength={960}
              onChange={(e) => edit(e.target.value)}
            />
            <h3>Preview</h3>
            <p>{preview}</p>
            <button onClick={() => run("draft", preview)}>Save draft</button>
            <button
              disabled={!state.draft || state.draft !== preview}
              onClick={() => run("release", preview)}
            >
              Simulate release
            </button>
          </article>
        )}
        {view !== "Server Dash" && view !== "Analysis" && (
          <article>
            <h3>Audit history</h3>
            <p>Newest first · Identities and inputs hidden</p>
            {!state.audit.length && <p>No actions yet.</p>}
            {state.audit.map((entry, i) => (
              <div className="ops-line" key={state.audit.length - i}>
                {entry}
              </div>
            ))}
          </article>
        )}
      </div>
      <div role="status">{state.audit[0] || "Changes last until you leave Operations."}</div>
    </section>
  );
}
export default {
  id: "operations",
  title: "Operations",
  order: 60,
  View: Operations,
} satisfies Panel;
