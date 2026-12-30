import { T, Var, useGT } from "gt-react";
import { createContext, useContext, useState, useSyncExternalStore } from "react";
import type { Panel } from "../BoardShell";
import {
  colors,
  health,
  levels,
  simulate,
  summary,
  tasks,
  tiers,
  type Operation,
  type ProviderPort,
  type Task,
  type Tier,
} from "../../../../../../../packages/contracts/src/galaxy/board/providers/index.ts";
import { simulation } from "./simulation";
import "./providers.css";

export const ProviderConnection = createContext<ProviderPort | null>(null);
function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((x) => (
          <option key={x}>{x}</option>
        ))}
      </select>
    </label>
  );
}
function Switch({ label, on, toggle }: { label: string; on: boolean; toggle: () => void }) {
  const gt = useGT();
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={toggle}>
      {label} · {on ? gt`On` : gt`Off`}
    </button>
  );
}
const scenarios = ["Normal", "Exhausted", "Sign-in expired", "Off"] as const;
function Providers({ port }: { port: ProviderPort }) {
  const gt = useGT();
  const f = useSyncExternalStore(port.subscribe, port.read);
  const [page, show] = useState("Routing");
  const [message, say] = useState("");
  const [device, setDevice] = useState("All");
  const [task, setTask] = useState<Task>("Build");
  const [tier, setTier] = useState<Tier | "Auto">("Auto");
  const [id, setId] = useState("None");
  const [scenario, setScenario] = useState<(typeof scenarios)[number]>("Normal");
  const [target, setTarget] = useState(f.accounts[0]?.id ?? "");
  const [filter, setFilter] = useState("All");
  const [busy, setBusy] = useState(false);
  async function send(operation: Operation, fields: Record<string, unknown>) {
    setBusy(true);
    try {
      // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- The isolated browser preview has no Effect runtime.
      await port.send(operation, { ...fields, revision: f.revision }, crypto.randomUUID());
      say(gt`Saved for new work. Running jobs stay assigned.`);
    } catch {
      say(gt`Could not save. Check permissions, account status and current settings.`);
    } finally {
      setBusy(false);
    }
  }
  const ticket = f.tickets.find((t) => t.id === id);
  const trial = {
    ...f,
    accounts: f.accounts.map((a) =>
      a.id !== target
        ? a
        : {
            ...a,
            remaining: scenario === "Exhausted" ? 0 : a.remaining,
            verified: scenario !== "Sign-in expired" && a.verified,
            enabled: scenario !== "Off" && a.enabled,
          },
    ),
  };
  const devices = ["All", ...f.machines.map((m) => m.id)];
  const results = simulate(trial, {
    machine: device,
    task,
    ...(tier === "Auto" ? {} : { tier }),
    ...(ticket ? { ticket: id } : {}),
  });
  const costs = f.history.filter((h) => filter === "All" || h.machine === filter);
  return (
    <div data-provider="board">
      <div data-provider="row">
        <h2>
          <T>Providers</T>
        </h2>
        {["Routing", "Accounts", "Models", "Spend & context", "Control Room summary"].map((x) => (
          <button
            key={x}
            aria-pressed={x === page}
            onClick={() => {
              show(x);
              say("");
            }}
          >
            {x}
          </button>
        ))}
      </div>
      <p role="status">{message}</p>
      <fieldset disabled={busy}>
        {page === "Routing" && (
          <>
            <section>
              <h3>
                <T>Route simulator</T>
              </h3>
              <div data-provider="row">
                <Select label={gt`Machine`} options={devices} value={device} onChange={setDevice} />
                <Select
                  label={gt`Ticket`}
                  options={["None", ...f.tickets.map((t) => t.id)]}
                  value={id}
                  onChange={(v) => {
                    setId(v);
                    setTier("Auto");
                  }}
                />
                {!ticket && (
                  <Select label={gt`Work type`} options={tasks} value={task} onChange={setTask} />
                )}
                {!ticket?.running && (
                  <Select
                    label={gt`Trial tier`}
                    options={["Auto", ...tiers] as const}
                    value={tier}
                    onChange={setTier}
                  />
                )}
                <Select
                  label={gt`Test account`}
                  options={f.accounts.map((a) => a.id)}
                  value={target}
                  onChange={setTarget}
                />
                <Select
                  label={gt`Condition`}
                  options={scenarios}
                  value={scenario}
                  onChange={setScenario}
                />
              </div>
              <div aria-live="polite" data-provider="grid">
                {results.map(({ assignment: a, tier: resultTier, reason }, i) => (
                  <article key={a?.machine ?? i}>
                    <strong>{a?.machine ?? (device === "All" ? f.machines[i]?.id : device)}</strong>
                    <h3>{a?.model ?? gt`No eligible model`}</h3>
                    {a?.billing} {a ? "· " : ""}
                    {reason === "Running · pinned" ? reason : resultTier + " · " + reason}
                  </article>
                ))}
              </div>
              <p>
                <T>
                  Cards show trial conditions. Running jobs stay assigned. Included quota comes
                  first. Paid overflow requires permission on that machine.
                </T>
              </p>
            </section>
            {ticket && !ticket.running && (
              <section>
                <h3>
                  <T>
                    <Var>{ticket.id}</Var> · Minimum <Var>{ticket.floor}</Var>
                  </T>
                </h3>
                <div data-provider="row">
                  <Select
                    label={gt`Assigned work type`}
                    value={ticket.task}
                    options={tasks}
                    onChange={(task) => send("classify", { ticket: id, task })}
                  />
                  <Select
                    label={gt`Assigned tier`}
                    value={ticket.tier ?? "Auto"}
                    options={["Auto", ...tiers.slice(tiers.indexOf(ticket.floor))]}
                    onChange={(v) =>
                      send("classify", { ticket: id, tier: v === "Auto" ? null : v })
                    }
                  />
                </div>
              </section>
            )}
            <div data-provider="grid">
              {trial.accounts.map((a) => (
                <article key={a.id} data-color={a.color}>
                  <h3>
                    {a.id} · {health(a)}
                  </h3>
                  <meter min={0} max={100} value={a.remaining} aria-label={a.id + " quota"} />
                  <p>
                    <T>
                      <Var>{a.remaining}</Var>% left · <Var>{a.floor}</Var>% reserve
                    </T>
                  </p>
                </article>
              ))}
            </div>
          </>
        )}
        {page === "Accounts" && (
          <div data-provider="grid">
            {f.accounts.map((a) => {
              const update = (op: Operation, fields = {}) => send(op, { account: a.id, ...fields });
              return (
                <article key={a.id} data-color={a.color}>
                  <h3>
                    {a.id} · {health(a)}
                  </h3>
                  <p>
                    {a.owner} · {a.verified ? gt`Verified` : gt`Unverified`}
                  </p>
                  <p>
                    <T>
                      Allowed on <Var>{a.allowed.join(", ")}</Var>
                    </T>
                  </p>
                  <meter min={0} max={100} value={a.remaining} aria-label={a.id + " quota"} />
                  <p>
                    <T>
                      <Var>{a.remaining}</Var>% left · <Var>{a.floor}</Var>% reserve
                    </T>
                  </p>
                  <div data-provider="row">
                    <Switch
                      label={gt`Power`}
                      on={a.enabled}
                      toggle={() => update("power", { enabled: !a.enabled })}
                    />
                    <Switch
                      label={gt`Link`}
                      on={a.linked}
                      toggle={() => update("link", { enabled: !a.linked })}
                    />
                    <button disabled={!a.linked || a.verified} onClick={() => update("sign-in")}>
                      <T>Sign in</T>
                    </button>
                    <button disabled={!a.verified} onClick={() => update("refresh")}>
                      <T>Refresh quota</T>
                    </button>
                    <Switch
                      label={gt`Sharing`}
                      on={a.shared}
                      toggle={() => update("share", { enabled: !a.shared })}
                    />
                    <Select
                      label={gt`Appearance`}
                      options={colors}
                      value={a.color}
                      onChange={(color) => update("appearance", { color })}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        )}
        {page === "Models" && (
          <section>
            <h3>
              <T>Model priority</T>
            </h3>
            <p>
              <T>Rank 1 is highest. Only eligible models in the selected tier compete.</T>
            </p>
            {f.models.map((m) => (
              <div key={m.id} data-provider="item">
                <strong>
                  <T>
                    <Var>{m.id}</Var> · <Var>{m.context}</Var>k ·{" "}
                    <Var>{m.paid ? gt`Paid` : gt`Included`}</Var>
                  </T>
                </strong>
                <Select
                  label={gt`Tier`}
                  options={tiers}
                  value={m.tier}
                  onChange={(tier) => send("models", { model: m.id, tier })}
                />
                <Select
                  label={gt`Rank`}
                  options={Array.from({ length: f.models.length }, (_, i) => String(i + 1))}
                  value={String(m.rank)}
                  onChange={(v) => send("models", { model: m.id, rank: Number(v) })}
                />
                <Switch
                  label={gt`Enabled`}
                  on={m.enabled}
                  toggle={() => send("models", { model: m.id, enabled: !m.enabled })}
                />
              </div>
            ))}
          </section>
        )}
        {page === "Spend & context" && (
          <>
            <div data-provider="grid">
              {f.machines.map((m) => (
                <article key={m.id}>
                  <h3>{m.id}</h3>
                  <div data-provider="row">
                    <Select
                      label={gt`Spending`}
                      options={levels}
                      value={m.level}
                      onChange={(level) => send("spend", { machine: m.id, level })}
                    />
                    <Switch
                      label={gt`Sync spending`}
                      on={f.synced}
                      toggle={() => send("spend", { machine: m.id, synced: !f.synced })}
                    />
                    <Switch
                      label={gt`Paid overflow`}
                      on={m.overflow}
                      toggle={() => send("spend", { machine: m.id, overflow: !m.overflow })}
                    />
                  </div>
                  <form
                    key={m.context}
                    data-provider="row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void send("context", {
                        machine: m.id,
                        action: "save",
                        context: Number(new FormData(e.currentTarget).get("size")),
                      });
                    }}
                  >
                    <label>
                      <T>Context (k)</T>
                      <input
                        name="size"
                        type="number"
                        required
                        min="1"
                        max="1000000"
                        defaultValue={m.context}
                      />
                    </label>
                    <button>
                      <T>Save</T>
                    </button>
                    {["probe", "sync"].map((action) => (
                      <button
                        type="button"
                        key={action}
                        onClick={() => send("context", { machine: m.id, action })}
                      >
                        {action === "probe" ? gt`Use detected` : gt`Sync context`}
                      </button>
                    ))}
                  </form>
                  <p>
                    <T>
                      Detected <Var>{m.detected}</Var>k · Sync copies this size to all machines.
                    </T>
                  </p>
                </article>
              ))}
            </div>
            <section>
              <div data-provider="row">
                <h3>
                  <T>
                    Cost history · $
                    <Var>{(costs.reduce((n, h) => n + h.cents, 0) / 100).toFixed(2)}</Var>
                  </T>
                </h3>
                <Select label={gt`Machine`} value={filter} options={devices} onChange={setFilter} />
              </div>
              {costs.map((h) => (
                <div data-provider="item" key={h.id}>
                  <span>
                    {h.date} · {h.machine}
                  </span>
                  <strong>{h.model}</strong>
                  <span>
                    <T>
                      <Var>{h.units}</Var> units · $<Var>{(h.cents / 100).toFixed(2)}</Var>
                    </T>
                  </span>
                </div>
              ))}
            </section>
          </>
        )}
        {page === "Control Room summary" && (
          <section>
            <h3>
              <T>Control Room · Read only</T>
            </h3>
            {summary(f).map((a) => (
              <p key={a.name}>
                <T>
                  <Var>{a.name}</Var> · <Var>{a.status}</Var> · <Var>{a.remaining}</Var>% left
                </T>
              </p>
            ))}
            {f.tickets.map(
              (t) =>
                t.running && (
                  <p key={t.id}>
                    <T>
                      <Var>{t.id}</Var> · <Var>{t.running.machine}</Var> ·{" "}
                      <Var>{t.running.model}</Var> · Running
                    </T>
                  </p>
                ),
            )}
          </section>
        )}
      </fieldset>
    </div>
  );
}
export default {
  id: "providers",
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Board registration requires a static title before React mounts.
  title: "Providers",
  order: 4,
  View: function ProviderView() {
    const gt = useGT();
    const port = useContext(ProviderConnection);
    const [demo, setDemo] = useState<ProviderPort | null>(null);
    if (port) return <Providers port={port} />;
    return (
      <div data-provider="board">
        <div data-provider="row">
          <span>
            {demo ? gt`Simulation · Sample accounts only` : gt`Provider connection unavailable`}
          </span>
          <button onClick={() => setDemo(demo ? null : simulation())}>
            {demo ? gt`Exit simulation` : gt`Start simulation`}
          </button>
        </div>
        {demo && <Providers port={demo} />}
      </div>
    );
  },
} satisfies Panel;
