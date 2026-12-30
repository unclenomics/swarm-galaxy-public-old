import { createContext, useContext, useEffect, useRef, useState, type FormEvent } from "react";
import type { Panel, PanelProps } from "../BoardShell";
import type {
  Action,
  WorkClient,
  WorkList,
  Ticket,
} from "../../../../../../../packages/contracts/src/galaxy/board/work";
import "./work.css";

export const WorkConnection = createContext<WorkClient | null>(null);
const empty: WorkList = { tickets: [], groups: [], sprints: [], history: [] };
function values(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget));
}
function split(value: unknown) {
  return String(value ?? "")
    .split(/[,\s]+/)
    .filter(Boolean);
}
export function WorkPanel({ snapshot, notify }: PanelProps) {
  const api = useContext(WorkConnection);
  const [data, setData] = useState(empty);
  const [query, search] = useState("");
  const [filter, select] = useState("all");
  const [selected, inspect] = useState("");
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const [mode, show] = useState("ticket");
  const [draft, draftText] = useState("");
  const pending = useRef(false);
  const generation = useRef(0);
  async function refresh() {
    const n = ++generation.current;
    if (!api) return;
    try {
      const next = await api.read();
      if (n === generation.current) {
        setData(next);
        report("");
      }
    } catch {
      if (n === generation.current) report("Could not load work. Try again.");
    }
  }
  useEffect(() => {
    setData(empty);
    inspect("");
    void refresh();
    return () => {
      generation.current++;
    };
  }, [api]);
  const ticket = data.tickets.find((t) => t.id === selected);
  async function send(action: Action, input: Record<string, unknown>, target = selected) {
    if (!api || pending.current) return false;
    pending.current = true;
    wait(true);
    report("");
    try {
      await api.send(action, input, crypto.randomUUID());
      await refresh();
      inspect(target);
      show("ticket");
      notify("Saved · " + action);
      if (action === "create") {
        draftText("");
        select("all");
        search("");
      }
      return true;
    } catch (e) {
      report(e instanceof Error ? e.message : "Could not save changes.");
    } finally {
      wait(false);
      pending.current = false;
    }
  }
  const match = (...fields: string[]) =>
    fields.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  if (!api)
    return (
      <section className="work">
        <h2>To-do</h2>
        <p>Read only · Connect a work service to edit tickets or start workers.</p>
        <input
          aria-label="Search tickets"
          placeholder="Search tickets"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {snapshot.tickets
          .filter((t) => match(t.id, t.name, t.ticket_state))
          .map((t) => (
            <p key={t.id}>
              {t.id} · {t.name} · {t.ticket_state}
            </p>
          ))}
      </section>
    );
  const group = (t: Ticket) => data.groups.find((g) => g.id === t.grp);
  const rank = (t: Ticket) =>
    data.sprints.find((s) => s.id === t.sprint && s.state === "active")?.id ?? Infinity;
  const priority = (t: Ticket) => t.priority || group(t)?.priority || 3;
  const list = data.tickets
    .filter(
      (t) =>
        (filter === "removed"
          ? t.state === "dropped"
          : t.state !== "dropped" &&
            (filter === "all" ||
              (filter === "ready" && t.state === "open" && !t.blockers.length) ||
              (filter === "backlog" && !t.sprint) ||
              filter === "s" + t.sprint ||
              filter === "g" + t.grp)) &&
        match(t.id, t.game, t.title, t.body, t.owner, t.grp, group(t)?.name ?? "", t.state),
    )
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (a.sprint === b.sprint ? a.pos - b.pos : 0) ||
        priority(a) - priority(b) ||
        a.id.localeCompare(b.id),
    );
  const ref = { id: selected, version: ticket?.version };
  const sprints = data.sprints.filter((s) => s.state !== "closed");
  const active = sprints.find((s) => "s" + s.id === filter);
  const creating = mode === "new";
  return (
    <section className="work">
      <div className="tools">
        <h2>To-do</h2>
        <button
          onClick={() => {
            show("new");
            inspect("");
          }}
        >
          New ticket
        </button>
        <button onClick={() => show("group")}>New group</button>
        <button onClick={() => show("sprint")}>New sprint</button>
        <button onClick={() => show("cleanup")}>Clean backlog</button>
        <button onClick={() => show("spawn")}>Quick task</button>
        <button disabled={busy} onClick={() => void refresh()}>
          Reload
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={busy} className="columns">
        <div>
          <div className="tools">
            <input
              placeholder="Search tickets"
              aria-label="Search tickets"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <select aria-label="View work" value={filter} onChange={(e) => select(e.target.value)}>
              <option value="all">All tickets</option>
              <option value="ready">Ready</option>
              <option value="backlog">Backlog</option>
              <optgroup label="Sprints">
                {sprints.map((s) => (
                  <option key={s.id} value={"s" + s.id}>
                    {s.name} · {s.state}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Groups">
                {data.groups.map((g) => (
                  <option key={g.id} value={"g" + g.id}>
                    {g.name}
                  </option>
                ))}
              </optgroup>
              <option value="removed">Removed</option>
            </select>
          </div>
          {active && (
            <div className="tools">
              {[active.state === "active" ? "planned" : "active", "closed"].map((action) => (
                <button
                  key={action}
                  onClick={() => {
                    if (
                      action !== "closed" ||
                      confirm("Close this sprint and return its tickets to the backlog?")
                    )
                      void send("sprint", {
                        sprint: active.id,
                        expected: active.state,
                        action,
                      }).then((ok) => ok && select("all"));
                  }}
                >
                  {action === "planned"
                    ? "Pause"
                    : action === "active"
                      ? "Start sprint"
                      : "Close sprint"}
                </button>
              ))}
            </div>
          )}
          <div className="rows">
            {!list.length && <p>No matching tickets</p>}
            {list.map((t) => (
              <button
                type="button"
                key={t.id}
                aria-pressed={selected === t.id}
                onClick={() => {
                  inspect(t.id);
                  show("ticket");
                }}
              >
                <small>
                  {t.id} · P{priority(t)} · {t.state} {t.owner}{" "}
                  {t.blockers.length ? "· Waiting" : ""}
                </small>
                <strong>{t.title}</strong>
              </button>
            ))}
          </div>
        </div>
        <div className="inspector">
          {mode === "cleanup" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const ids = new FormData(e.currentTarget).getAll("chosen");
                void send("cleanup", {
                  selected: data.tickets
                    .filter((t) => ids.includes(t.id))
                    .map(({ id, version }) => ({ id, version })),
                });
              }}
            >
              <h3>Inactive workers</h3>
              <p>Only verified inactive assignments can be released.</p>
              {data.tickets
                .filter((t) => t.inactive)
                .map((t) => (
                  <label className="choice" key={t.version}>
                    <input name="chosen" type="checkbox" value={t.id} />
                    {t.id} · {t.title} · {t.owner}
                  </label>
                ))}
              <button disabled={!data.tickets.some((t) => t.inactive)}>Release selected</button>
            </form>
          ) : mode === "spawn" ? (
            <form onSubmit={(e) => void send("spawn", values(e))}>
              <h3>Quick task</h3>
              <label>
                Instruction
                <textarea required name="text" maxLength={8000} />
              </label>
              <button>Send instruction</button>
            </form>
          ) : mode === "group" || mode === "sprint" ? (
            <form
              key={mode}
              onSubmit={(e) => {
                const v = values(e);
                if (mode === "group")
                  void send("group", {
                    ...v,
                    depends: split(v.depends),
                    priority: Number(v.priority),
                  });
                else void send("sprint", { action: "new", ...v });
              }}
            >
              <h3>New {mode}</h3>
              {mode === "group" && (
                <>
                  <label>
                    Group ID
                    <input name="id" required />
                  </label>
                  <label>
                    Project
                    <input name="game" required />
                  </label>
                  <label>
                    Depends on
                    <input name="depends" />
                  </label>
                  <label>
                    Priority
                    <input name="priority" type="number" min="1" max="4" defaultValue="3" />
                  </label>
                </>
              )}
              <label>
                Name
                <input name="name" required />
              </label>
              <button>Create {mode}</button>
            </form>
          ) : creating || ticket ? (
            <div key={ticket?.version ?? "new"}>
              <h3>{creating ? "New ticket" : selected}</h3>
              {creating && (
                <label>
                  Draft from a request
                  <textarea
                    value={draft}
                    onChange={(e) => draftText(e.target.value)}
                    placeholder="First line becomes the title"
                  />
                </label>
              )}
              <form
                key={creating ? draft : ticket?.version}
                onSubmit={(e) => {
                  const v = values(e);
                  void send(
                    creating ? "create" : "edit",
                    { ...ref, ...v, depends: split(v.depends), priority: Number(v.priority) },
                    String(v.id ?? selected)
                      .trim()
                      .toUpperCase(),
                  );
                }}
              >
                {creating && (
                  <div className="tools">
                    <label>
                      Ticket ID
                      <input name="id" required />
                    </label>
                    <label>
                      Project
                      <input name="game" required />
                    </label>
                  </div>
                )}
                <fieldset
                  disabled={
                    !!ticket &&
                    (!!ticket.chat || !["open", "claimed", "blocked"].includes(ticket.state))
                  }
                >
                  <label>
                    Title
                    <input
                      name="title"
                      required
                      defaultValue={ticket?.title ?? draft.split("\n")[0]}
                    />
                  </label>
                  <label>
                    Description
                    <textarea
                      name="body"
                      defaultValue={ticket?.body ?? draft.split("\n").slice(1).join("\n")}
                    />
                  </label>
                  <label>
                    Done when
                    <textarea name="done_when" defaultValue={ticket?.done_when} />
                  </label>
                  <div className="tools">
                    <label>
                      Group
                      <select name="grp" defaultValue={ticket?.grp}>
                        <option value="">None</option>
                        {data.groups.map((g) => (
                          <option value={g.id} key={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Priority
                      <select name="priority" defaultValue={ticket?.priority ?? 0}>
                        {["Inherit", "First", "Soon", "Normal", "Later"].map((p, i) => (
                          <option key={p} value={i}>
                            {p}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label>
                    Depends on
                    <input name="depends" defaultValue={ticket?.depends.join(", ")} />
                  </label>
                  <button className="primary">{creating ? "Create ticket" : "Save changes"}</button>
                </fieldset>
              </form>
              {ticket && (
                <>
                  {ticket.blockers.length > 0 && (
                    <p role="status">Waiting for {ticket.blockers.join(", ")}</p>
                  )}
                  {ticket.chat && (
                    <button onClick={() => api.openChat(ticket.chat)}>Open worker chat</button>
                  )}
                  {!ticket.chat && ["open", "claimed"].includes(ticket.state) && (
                    <>
                      <form
                        className="tools"
                        onSubmit={(e) => {
                          const v = values(e);
                          void send("move", { ...ref, sprint: Number(v.sprint), before: v.before });
                        }}
                      >
                        <label>
                          Sprint
                          <select name="sprint" defaultValue={ticket.sprint}>
                            <option value="0">Backlog</option>
                            {sprints.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Before ticket
                          <input name="before" placeholder="Last" />
                        </label>
                        <button>Move</button>
                      </form>
                      <div className="tools">
                        {ticket.state === "open" ? (
                          <button
                            disabled={!!ticket.blockers.length}
                            onClick={() => void send("claim", ref)}
                          >
                            Claim
                          </button>
                        ) : (
                          <button onClick={() => void send("release", ref)}>Release</button>
                        )}
                        <button
                          className="primary"
                          disabled={!!ticket.blockers.length}
                          onClick={() => void send("launch", ref)}
                        >
                          Launch worker
                        </button>
                        {ticket.state === "open" && (
                          <button
                            onClick={() =>
                              void send("delete", ref).then((ok) => ok && select("removed"))
                            }
                          >
                            Remove
                          </button>
                        )}
                      </div>
                      <form
                        className="tools"
                        onSubmit={(e) => void send("attach", { ...ref, ...values(e) })}
                      >
                        <input
                          aria-label="HTTPS link"
                          name="ref"
                          required
                          type="url"
                          placeholder="https://"
                        />
                        <button>Attach link</button>
                      </form>
                    </>
                  )}
                  {ticket.attachments.map((link) => (
                    <p key={link}>
                      <a href={link} target="_blank" rel="noreferrer">
                        {link}
                      </a>
                    </p>
                  ))}
                  {ticket.state === "dropped" && (
                    <button
                      onClick={() =>
                        void send("restore", ref).then((ok) => ok && select("backlog"))
                      }
                    >
                      Restore
                    </button>
                  )}
                  <details>
                    <summary>History</summary>
                    {data.history
                      .filter((h) => h.ticket === selected)
                      .map((h, i) => (
                        <p key={i}>
                          {h.at} · {h.who} · {h.action} · {h.text}
                        </p>
                      ))}
                  </details>
                </>
              )}
            </div>
          ) : (
            <p>Choose a ticket to see its details and history.</p>
          )}
        </div>
      </fieldset>
    </section>
  );
}
export default { id: "work", title: "To-do", order: 20, View: WorkPanel } satisfies Panel;
