import { createContext, useContext, useEffect, useState } from "react";
import type { Panel, PanelProps } from "../BoardShell";
import type {
  Action,
  Entry,
  ReviewPort,
  Stage,
} from "../../../../../../../packages/contracts/src/galaxy/board/review/index";
import "./review.css";

const groups: Record<string, Stage[]> = {
  Review: ["review"],
  "Needs You": ["blocked", "question", "bug"],
  Films: ["queued", "running", "failed", "finished"],
  History: ["resolved", "returned", "cleared"],
};
const actions: Partial<Record<Stage, Partial<Record<Action, string>>>> = {
  blocked: { resolve: "Resolve blocker" },
  question: { resolve: "Send answer" },
  review: {
    approve: "Approve",
    return: "Return work",
    rescan: "Rescan",
    dedupe: "Find duplicates",
    auto: "Request automatic review",
  },
  bug: { transfer: "Transfer bug" },
  failed: { retry: "Retry film", restart: "Request runner restart", clear: "Clear" },
  finished: { clear: "Clear" },
  returned: { submit: "Submit again", ask: "Ask a question" },
};

function Evidence({ item, port }: { item: Entry; port: ReviewPort }) {
  const [media, setMedia] = useState<{ url: string; image: boolean }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    port
      .media(item.id, item.version)
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(blob);
        setMedia({ url, image: blob.type.startsWith("image/") });
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [item.id, item.version, port.media]);
  if (failed) return <p role="alert">Evidence unavailable. Refresh and check access.</p>;
  if (!media) return <p>Loading evidence…</p>;
  return media.image ? (
    <img src={media.url} alt={item.evidence?.label} />
  ) : (
    <video
      controls
      playsInline
      preload="metadata"
      aria-label={item.evidence?.label}
      src={media.url}
      onError={() => setFailed(true)}
    />
  );
}
function Detail({
  item,
  port,
  notify,
}: {
  item: Entry;
  port: ReviewPort | undefined;
  notify: PanelProps["notify"];
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choices =
    item.stage === "bug" ? item.targets?.filter((target) => target !== item.owner) : item.choices;
  const options = { ...actions[item.stage] };
  if (item.evidence?.archived) options.restore = "Request restore";
  async function send(action: Action) {
    if (!port || busy) return;
    setBusy(true);
    try {
      await port.send(action, {
        id: item.id,
        version: item.version,
        value: ["resolve", "return", "transfer", "ask", "submit"].includes(action) ? value : "",
      });
      notify(item.id + " · " + options[action] + " recorded");
    } catch {
      setError("This decision could not be saved. Refresh to check for changes.");
      setBusy(false);
    }
  }
  return (
    <article>
      <small>
        {item.id} · {item.stage}
        {item.owner && " · " + item.owner}
      </small>
      <h3>{item.title}</h3>
      <p>{item.detail}</p>
      {item.machine && (
        <p>
          {item.machine} · {item.slots?.length ? item.slots.join(" + ") : "No slots held"} · Retries{" "}
          {item.attempts ?? 0}
        </p>
      )}
      {item.evidence && (
        <figure>
          <figcaption>{item.evidence.label}</figcaption>
          {item.evidence.archived ? <p>Archived</p> : port && <Evidence item={item} port={port} />}
        </figure>
      )}
      {port && (
        <>
          {["blocked", "question", "bug", "review", "returned"].includes(item.stage) && (
            <label>
              {item.stage === "bug"
                ? "New owner"
                : item.stage === "review"
                  ? "Reason for returning work"
                  : "Response"}
              {choices?.length ? (
                <select value={value} onChange={(e) => setValue(e.target.value)}>
                  <option value="">Choose…</option>
                  {choices.map((choice) => (
                    <option key={choice}>{choice}</option>
                  ))}
                </select>
              ) : (
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              )}
            </label>
          )}
          <div className="review-actions">
            {(Object.keys(options) as Action[])
              .filter((action) => port.allowed.includes(action))
              .map((action) => (
                <button
                  key={action}
                  type="button"
                  disabled={
                    busy ||
                    !!error ||
                    (["resolve", "return", "transfer", "ask", "submit"].includes(action) &&
                      !value.trim()) ||
                    (action === "approve" && item.evidence?.archived)
                  }
                  onClick={() => void send(action)}
                >
                  {options[action]}
                </button>
              ))}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {!!item.history.length && (
        <details>
          <summary>Activity ({item.history.length})</summary>
          <ol>
            {item.history.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ol>
        </details>
      )}
    </article>
  );
}

export const ReviewSession = createContext<ReviewPort | undefined>(undefined);
export function Review({ snapshot, notify }: PanelProps) {
  const port = useContext(ReviewSession);
  const [group, setGroup] = useState("Review");
  const [selected, select] = useState("");
  const entries: readonly Entry[] =
    port?.entries ??
    snapshot.tickets.map((t) => ({
      id: t.id,
      title: t.name,
      stage: t.ticket_state as Stage,
      detail: "Read only. Connect an authorized review session to see evidence and respond.",
      version: 0,
      history: [],
    }));
  const visible = entries.filter((entry) => groups[group]!.includes(entry.stage));
  const current = visible.find((entry) => entry.id === selected) ?? visible[0];
  return (
    <section className="sg-review" aria-label="Review desk">
      <nav aria-label="Review filters">
        {Object.entries(groups).map(([name, stages]) => (
          <button
            key={name}
            type="button"
            aria-pressed={group === name}
            onClick={() => {
              setGroup(name);
              select("");
            }}
          >
            {name} <small>{entries.filter((entry) => stages.includes(entry.stage)).length}</small>
          </button>
        ))}
      </nav>
      {current ? (
        <div className="review-grid">
          <aside>
            {visible.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={current.id === entry.id}
                onClick={() => select(entry.id)}
              >
                <small>
                  {entry.id} · {entry.stage}
                </small>
                {entry.title}
              </button>
            ))}
          </aside>
          <Detail
            key={current.id + ":" + current.version}
            item={current}
            port={port}
            notify={notify}
          />
        </div>
      ) : (
        <p>No items in {group}.</p>
      )}
    </section>
  );
}
export default { id: "review", title: "Review", order: 30, View: Review } satisfies Panel;
