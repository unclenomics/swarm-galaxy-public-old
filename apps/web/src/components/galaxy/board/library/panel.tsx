import { useGT, mSource, msg } from "gt-react";
import { createContext, useContext, useRef, useEffect, useState } from "react";
import type { Panel } from "../BoardShell";
import {
  stages,
  statuses,
  type Change,
  type Clip,
  type Story,
  type Collection,
  type LibraryPort,
} from "../../../../../../../packages/contracts/src/galaxy/board/library/index";
import "./library.css";

export const LibraryConnection = createContext<LibraryPort | null>(null);
function newId() {
  // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- Browser-generated request IDs must exist before the asynchronous transport call.
  return crypto.randomUUID();
}
const pages = ["Plan", "Ideas", "Marketing", "Videos"] as const;
function Player({ blob }: { blob: Blob }) {
  const gt = useGT();
  const video = useRef<HTMLVideoElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the native video source alive only while its blob is displayed.
  useEffect(() => {
    const src = URL.createObjectURL(blob);
    if (video.current) video.current.src = src;
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  const [error, fail] = useState(false);
  return error ? (
    <p role="alert">{gt`Video unavailable. Refresh the library.`}</p>
  ) : (
    <video
      aria-label={gt`Private preview`}
      controls
      playsInline
      ref={video}
      onError={() => fail(true)}
    />
  );
}
function Desk({ port }: { port: LibraryPort }) {
  const gt = useGT();
  const [data, set] = useState<Collection>({ stories: [], clips: [], revision: 0 });
  const [page, go] = useState<(typeof pages)[number]>("Plan");
  const [query, search] = useState("");
  const [filter, filterBy] = useState("");
  const [base, remember] = useState<Story>();
  const [draft, edit] = useState<Story>();
  const [busy, wait] = useState(true);
  const [message, say] = useState("");
  const [media, play] = useState<{ id: string; blob: Blob }>();
  const [selected, select] = useState("");
  const [preview, show] = useState(false);
  async function run(job: () => Promise<void>, success: string) {
    wait(true);
    say("");
    try {
      await job();
      say(success);
    } catch {
      say(gt`Could not complete that action. Check access and refresh before retrying.`);
    } finally {
      wait(false);
    }
  }
  async function refresh() {
    set(await port.read());
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the paired connection on mount and ignore its response after disconnect.
  useEffect(() => {
    let active = true;
    port.read().then(
      (v) => {
        if (active) {
          set(v);
          wait(false);
        }
      },
      () => {
        if (active) {
          wait(false);
          say(gt`Library unavailable. Check your connection.`);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [port, gt]);
  function send(change: Change) {
    void run(
      async () => {
        if (
          page === "Plan" &&
          base &&
          JSON.stringify(base) !== JSON.stringify(data.stories.find((item) => item.id === base.id))
        ) {
          throw Error("Draft has changed");
        }
        await port.send(change, data.revision, newId());
        await refresh();
        if (page === "Plan" && change.operation === "save") {
          edit(undefined);
          show(false);
        }
        if (change.operation === "save") {
          go("Ideas");
          select(change.story.id);
          search("");
          filterBy("");
        }
      },
      change.operation === "convert" ? gt`Added to Tickets.` : gt`Saved.`,
    );
  }
  function open(next: typeof page, id = "") {
    go(next);
    select(id);
    search("");
    filterBy("");
    play(undefined);
    say("");
  }
  const matches = (text: string) => text.toLowerCase().includes(query.toLowerCase().trim());
  const stories = data.stories.filter(
    (s) =>
      matches([s.game, s.title, s.brief, s.ticket].join(" ")) && (!filter || s.stage === filter),
  );
  const clips = data.clips.filter(
    (c) =>
      matches([c.game, c.title, c.status, c.availability].join(" ")) &&
      (!filter || c.status === filter || c.availability === filter),
  );
  const videos = page === "Videos";
  const story = stories.find((s) => s.id === selected) ?? stories[0];
  const clip = clips.find((c) => c.id === selected) ?? clips[0];
  const current = page === "Plan" ? draft : story;
  const saved = data.stories.some((s) => s.id === draft?.id);
  function create() {
    remember(undefined);
    edit({
      id: newId(),
      title: "",
      game: "",
      brief: "",
      outcome: "",
      stage: "Idea",
      clips: [],
    });
    show(false);
    open("Plan");
  }
  return (
    <section data-library="lib-desk" aria-label={gt`Planning library`}>
      <fieldset disabled={busy}>
        <header>
          {pages.map((name) => (
            <button key={name} aria-pressed={page === name} onClick={() => open(name)}>
              {name}
            </button>
          ))}
          <button data-library="lib-refresh" onClick={() => void run(refresh, gt`Up to date.`)}>
            {gt`Refresh`}
          </button>
        </header>
        <p role="status">{busy ? gt`Working…` : message}</p>
        {page === "Plan" && !draft && (
          <article>
            <h2>{gt`Plan your next project`}</h2>
            <p>{gt`Describe the idea, attach reference clips and preview the work before saving.`}</p>
            <button data-library="primary" onClick={create}>
              {gt`New plan`}
            </button>
          </article>
        )}
        {page === "Plan" && draft && !preview ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              show(true);
            }}
          >
            <label>
              {gt`Title`}
              <input
                required
                maxLength={240}
                value={draft.title}
                onChange={(e) => edit({ ...draft, title: e.target.value })}
              />
            </label>
            <label>
              {gt`Project`}
              <input
                required
                disabled={saved}
                pattern="[a-z][a-z0-9\-]*"
                placeholder={gt`Project code, for example demo`}
                maxLength={24}
                value={draft.game}
                onChange={(e) => edit({ ...draft, game: e.target.value, clips: [] })}
              />
            </label>
            <label>
              {gt`Brief`}
              <textarea
                required
                maxLength={10000}
                value={draft.brief}
                onChange={(e) => edit({ ...draft, brief: e.target.value })}
              />
            </label>
            <label>
              {gt`Done when`}
              <textarea
                required
                maxLength={2000}
                value={draft.outcome}
                onChange={(e) => edit({ ...draft, outcome: e.target.value })}
              />
            </label>
            <label>
              {gt`Marketing stage`}
              <select
                value={draft.stage}
                onChange={(e) => edit({ ...draft, stage: e.target.value as Story["stage"] })}
              >
                {stages.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <div>
              {gt`Reference clips`}
              {data.clips
                .filter((c) => c.game === draft.game)
                .map((c) => (
                  <label key={c.id}>
                    <input
                      type="checkbox"
                      checked={draft.clips.includes(c.id)}
                      onChange={(e) =>
                        edit({
                          ...draft,
                          clips: e.target.checked
                            ? [...draft.clips, c.id]
                            : draft.clips.filter((id) => id !== c.id),
                        })
                      }
                    />
                    {c.title}
                  </label>
                ))}
            </div>
            <footer>
              <button data-library="primary">{gt`Preview plan`}</button>
              <button type="button" onClick={() => edit(undefined)}>
                {gt`Discard draft`}
              </button>
            </footer>
          </form>
        ) : (
          <div data-library="lib-grid">
            {page !== "Plan" && (
              <aside>
                <input
                  type="search"
                  aria-label={gt`Search library`}
                  placeholder={gt`Search title or project`}
                  value={query}
                  onChange={(e) => {
                    search(e.target.value);
                    play(undefined);
                  }}
                />
                <select
                  aria-label={gt`Filter`}
                  value={filter}
                  onChange={(e) => {
                    filterBy(e.target.value);
                    play(undefined);
                  }}
                >
                  <option value="">
                    {gt`All`} {videos ? gt`videos` : gt`stages`}
                  </option>
                  {(videos ? [...statuses, "Ready", "Archived", "Missing"] : stages).map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
                {!videos && (
                  <button onClick={draft ? () => open("Plan") : create}>
                    {draft ? gt`Resume draft` : gt`New plan`}
                  </button>
                )}
                {(videos ? clips : stories).map((item) => (
                  <button
                    key={item.id}
                    aria-pressed={item.id === (videos ? clip : story)?.id}
                    onClick={() => {
                      select(item.id);
                      play(undefined);
                    }}
                  >
                    {item.title}
                    <small>
                      {item.game} · {"stage" in item ? item.stage : item.availability}
                    </small>
                  </button>
                ))}
              </aside>
            )}
            {videos ? (
              clip ? (
                <article key={clip.id}>
                  <small>
                    {gt`Private video`} · {clip.game}
                  </small>
                  <h2>{clip.title}</h2>
                  {clip.availability === "Missing" ? (
                    <p>{gt`Media missing. No archive copy is available.`}</p>
                  ) : clip.availability === "Archived" ? (
                    <button
                      data-library="primary"
                      onClick={() =>
                        void run(
                          async () => {
                            await port.restore(clip.id);
                            await refresh();
                            filterBy("");
                            search("");
                            select(clip.id);
                          },
                          gt`Restore requested.`,
                        )
                      }
                    >
                      {gt`Restore video`}
                    </button>
                  ) : media?.id === clip.id ? (
                    <Player blob={media.blob} />
                  ) : (
                    <button
                      data-library="primary"
                      onClick={() =>
                        void run(
                          async () => play({ id: clip.id, blob: await port.play(clip.id) }),
                          "",
                        )
                      }
                    >
                      {gt`Open player`}
                    </button>
                  )}
                  <form
                    key={clip.status}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const f = new FormData(e.currentTarget);
                      send({
                        operation: "status",
                        id: clip.id,
                        status: f.get("status") as Clip["status"],
                        note: String(f.get("note")),
                      });
                    }}
                  >
                    <label>
                      {gt`Review status`}
                      <select name="status" defaultValue={clip.status}>
                        {statuses.map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {gt`Note for changes`}
                      <input name="note" defaultValue={clip.note} maxLength={400} />
                    </label>
                    <button>{gt`Save status`}</button>
                  </form>
                </article>
              ) : (
                <p>{gt`No matching videos.`}</p>
              )
            ) : current ? (
              <article>
                <small>
                  {current.game} · {current.stage}
                </small>
                <h2>{current.title}</h2>
                <p>{current.brief}</p>
                <h3>{gt`Done when`}</h3>
                <p>{current.outcome}</p>
                {current.clips.map((id) => {
                  const ref = data.clips.find((c) => c.id === id);
                  return ref ? (
                    <button key={id} onClick={() => open("Videos", id)}>
                      {ref.title} · {ref.availability}
                    </button>
                  ) : (
                    <p key={id}>{gt`Attachment unavailable`}</p>
                  );
                })}
                <footer>
                  {page === "Plan" ? (
                    <>
                      <button onClick={() => show(false)}>{gt`Edit plan`}</button>
                      <button
                        data-library="primary"
                        onClick={() => send({ operation: "save", story: current })}
                      >
                        {gt`Save idea`}
                      </button>
                    </>
                  ) : current.ticket ? (
                    <strong>
                      {gt`Ticket`} {current.ticket}
                    </strong>
                  ) : (
                    <>
                      <button
                        data-library="primary"
                        onClick={() => send({ operation: "convert", id: current.id })}
                      >
                        {gt`Create ticket`}
                      </button>
                      <button
                        disabled={!!draft}
                        onClick={() => {
                          remember(current);
                          edit(current);
                          show(false);
                          open("Plan");
                        }}
                      >
                        {gt`Edit idea`}
                      </button>
                      {page === "Marketing" && (
                        <select
                          aria-label={gt`Change stage`}
                          value={current.stage}
                          onChange={(e) =>
                            send({
                              operation: "save",
                              story: { ...current, stage: e.target.value as Story["stage"] },
                            })
                          }
                        >
                          {stages.map((x) => (
                            <option key={x}>{x}</option>
                          ))}
                        </select>
                      )}
                      <button
                        onClick={() => {
                          if (window.confirm(gt`Delete this idea?`))
                            send({ operation: "remove", id: current.id });
                        }}
                      >
                        {gt`Delete`}
                      </button>
                    </>
                  )}
                </footer>
              </article>
            ) : (
              page !== "Plan" && <p>{gt`No matching ideas.`}</p>
            )}
          </div>
        )}
      </fieldset>
    </section>
  );
}
function View() {
  const gt = useGT();
  const port = useContext(LibraryConnection);
  return port ? (
    <Desk port={port} />
  ) : (
    <p>{gt`Connect to an authorized library to plan work and preview private videos.`}</p>
  );
}
export default {
  id: "library",
  get title() {
    return mSource(msg("Library"));
  },
  order: 50,
  View,
} satisfies Panel;
