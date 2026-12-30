import { simulation } from "./simulation";
import { createContext, useContext, useRef, useState, useSyncExternalStore } from "react";
import type { Panel } from "../BoardShell";
import {
  candidates,
  modes,
  type ControlPort,
  type Action,
  type Seat,
  type Mode,
} from "../../../../../../../packages/contracts/src/galaxy/board/control/index";
import "./well.css";

export const ControlConnection = createContext<ControlPort | null>(null);
function status(online: boolean, seat: Seat) {
  if (!online) return "Offline";
  if (seat.workers.length) return seat.workers.every((w) => w.paused) ? "Paused" : "Busy";
  return seat.mode === "Off" ? "Off" : "Free";
}
const origin = { x: 0, y: 0 };
const colors = ["#69d9ff", "#c4a2ff", "#f5bd76"];
function Well({ port }: { port: ControlPort }) {
  const room = useSyncExternalStore(port.subscribe, port.read);
  const [selected, select] = useState("");
  const [focus, setFocus] = useState("");
  const [pan, move] = useState(origin);
  const [project, setProject] = useState("");
  const [jobId, setJob] = useState("");
  const [providerId, setProvider] = useState("");
  const [guest, inspectGuest] = useState("");
  const [notice, say] = useState("");
  const [terminal, show] = useState<{ thread: string; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const drag = useRef<{ x: number; y: number; id: number } | null>(null);
  const machine =
    room.machines.find((m) => m.seats.some((s) => s.id === selected)) ??
    room.machines.find((m) => m.id === focus) ??
    room.machines[0];
  const seat = machine?.seats.find((s) => s.id === selected) ?? machine?.seats[0];
  const providers = room.providers.filter((p) => p.available);
  const provider = providers.find((p) => p.name === providerId) ?? providers[0];
  const jobs = room.jobs.filter((j) => !project || j.project === project);
  const job = jobs.find((j) => j.id === jobId) ?? jobs[0];
  const options = job ? candidates(room, job) : [];
  const systems = focus ? room.machines.filter((m) => m.id === focus) : room.machines;
  const seats = room.machines.flatMap((m) => m.seats.map((s) => status(m.online, s)));
  function center(id: string) {
    setFocus(id);
    move(origin);
    select(room.machines.find((m) => m.id === id)?.seats[0]?.id ?? "");
    show(null);
    say("");
  }
  async function send(command: Action) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    show(null);
    say("");
    try {
      await port.send(command, room.revision, crypto.randomUUID());
      if ("task" in command) {
        const target = port
          .read()
          .machines.flatMap((m) => m.seats)
          .find((s) => s.workers.some((w) => w.task === command.task));
        if (target) {
          select(target.id);
          setFocus("");
          move(origin);
        }
        say(command.task + " assigned to " + (target?.id ?? "a seat"));
      } else say("Control updated");
    } catch {
      say("Could not apply that change. Check the current seat and try again.");
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  function shift(x: number, y: number) {
    move({ x: Math.max(-260, Math.min(260, x)), y: Math.max(-150, Math.min(150, y)) });
  }
  return (
    <section className="well" aria-label="Control Room">
      <div className="well-head">
        <h2>Galaxy Well</h2>
        <span>
          {seats.filter((s) => s === "Busy").length} busy ·{" "}
          {seats.filter((s) => s === "Free").length} free ·{" "}
          {seats.filter((s) => s === "Offline").length} offline
        </span>
        <button
          aria-pressed={room.gravity}
          disabled={pending}
          onClick={() => send({ operation: "gravity", enabled: !room.gravity })}
        >
          Gravity {room.gravity ? "on" : "off"}
        </button>
        <button onClick={() => center("")}>Reset view</button>
      </div>
      <div className="well-grid">
        <div
          className="well-space"
          role="group"
          aria-label="Galaxy map"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              center("");
              return;
            }
            if (e.target !== e.currentTarget) return;
            const d = (
              {
                ArrowLeft: [-32, 0],
                ArrowRight: [32, 0],
                ArrowUp: [0, -32],
                ArrowDown: [0, 32],
              } as Record<string, [number, number]>
            )[e.key];
            if (d) {
              e.preventDefault();
              shift(pan.x + d[0], pan.y + d[1]);
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || (e.target as Element).closest("button")) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id: e.pointerId, x: e.clientX - pan.x, y: e.clientY - pan.y };
          }}
          onPointerMove={(e) => {
            const a = drag.current;
            if (a?.id === e.pointerId) shift(e.clientX - a.x, e.clientY - a.y);
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          <div
            className="well-plane"
            style={{ transform: "translate(" + pan.x + "px," + pan.y + "px)" }}
          >
            <svg aria-hidden="true" width="100%" height="100%">
              {Array.from({ length: 210 }, (_, i) => (
                <circle
                  key={i}
                  cx={((i * 71.283) % 100) + "%"}
                  cy={((i * i * 3.177) % 100) + "%"}
                  r={i % 11 === 0 ? 1.5 : 0.8}
                  fill="#b6dafa"
                  opacity={0.2 + (i % 5) * 0.11}
                />
              ))}
            </svg>
            {systems.map((m, i) => {
              const count = systems.length,
                cols = Math.ceil(Math.sqrt(count));
              const last = count % cols;
              const row = Math.floor(i / cols);
              const x =
                (((i % cols) + 0.5) * 100) /
                (last && row === Math.floor(count / cols) ? last : cols);
              const y = ((row + 0.5) * 100) / Math.ceil(count / cols);
              const tint = m.online ? colors[room.machines.indexOf(m) % 3] : "#a0aabd";
              const radius = focus ? Math.min(174, 112 + m.seats.length * 5) : 94;
              return (
                <div
                  key={m.id}
                  className="well-system"
                  style={{
                    left: x + "%",
                    top: y + "%",
                    color: tint,
                    width: radius * 2,
                    height: radius * 2,
                  }}
                >
                  <button
                    className="well-core"
                    aria-label={"Focus " + m.name}
                    aria-pressed={focus === m.id}
                    onClick={() => center(m.id)}
                  >
                    <i style={{ color: tint }} />
                    {m.name}
                    <small>{m.online ? m.cpu + "% CPU" : "Offline"}</small>
                  </button>
                  {m.seats.map((s, k) => {
                    const angle = (2 * Math.PI * k) / m.seats.length - Math.PI / 2;
                    const state = status(m.online, s);
                    return (
                      <button
                        key={s.id}
                        className="well-seat"
                        data-state={state}
                        aria-label={s.id + " " + state}
                        aria-pressed={seat?.id === s.id}
                        style={{
                          left: radius * (1 + Math.cos(angle)),
                          top: radius * (1 + Math.sin(angle)),
                        }}
                        onClick={() => {
                          select(s.id);
                          show(null);
                          say("");
                        }}
                      >
                        {s.id}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
          {machine?.visitors.map((name) => (
            <button
              key={name}
              className="well-guest"
              aria-expanded={guest === name}
              onClick={() => inspectGuest(guest === name ? "" : name)}
            >
              ◇ {name}
              {guest === name ? " · Guest on " + machine.name + " · No lease" : ""}
            </button>
          ))}
          <div className="well-guide">Drag or use arrows to pan · Select a planet to focus</div>
        </div>
        <aside aria-label="Seat inspector">
          {seat && machine ? (
            <>
              <div className="well-row">
                <h3>
                  {machine.name} / {seat.id}
                </h3>
                <strong>{status(machine.online, seat)}</strong>
              </div>
              <p>
                {machine.online
                  ? machine.cpu + "% CPU · " + machine.memory + "% memory"
                  : "Last known seats · controls unavailable"}
              </p>

              <label className="well-row">
                Next lease
                <select
                  disabled={pending || !machine.online}
                  value={seat.mode}
                  onChange={(e) =>
                    send({ operation: "slot-types", seat: seat.id, mode: e.target.value as Mode })
                  }
                >
                  {modes.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </label>
              {seat.workers.map((w) => (
                <article key={w.thread}>
                  <b>
                    {w.task} · {w.name}
                  </b>
                  <p>
                    {w.provider} · {w.paused ? "Paused" : w.progress + "% complete"}
                  </p>
                  <progress max="100" value={w.progress} aria-label={w.task} />
                  <div className="well-row">
                    <button
                      disabled={!machine.online || pending}
                      onClick={() =>
                        send({
                          operation: w.paused ? "resume" : "pause",
                          seat: seat.id,
                          thread: w.thread,
                        })
                      }
                    >
                      {w.paused ? "Resume" : "Pause"}
                    </button>
                    <button
                      disabled={!machine.online}
                      onClick={async () => {
                        try {
                          if (terminal?.thread === w.thread) {
                            show(null);
                            return;
                          }
                          show({ thread: w.thread, text: await port.terminal(seat.id, w.thread) });
                        } catch {
                          say("Terminal unavailable");
                        }
                      }}
                    >
                      Terminal
                    </button>
                  </div>
                  {terminal?.thread === w.thread && <output>{terminal.text}</output>}
                </article>
              ))}
              {!seat.workers.length && (
                <p>
                  {machine.online
                    ? seat.mode === "Off"
                      ? "Not accepting work"
                      : "No active lease"
                    : "Reconnect to inspect workers"}
                </p>
              )}
            </>
          ) : (
            <p>No seats connected</p>
          )}
          <h3>Quick launch</h3>
          <div className="well-row">
            <select
              aria-label="Project"
              value={project}
              onChange={(e) => setProject(e.target.value)}
            >
              <option value="">All projects</option>
              {[
                ...new Set(
                  room.jobs
                    .map((j) => j.project)
                    .concat(project)
                    .filter(Boolean),
                ),
              ].map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
            <select
              aria-label="Provider"
              value={provider?.name ?? ""}
              onChange={(e) => setProvider(e.target.value)}
            >
              {providers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} · {p.remaining}%
                </option>
              ))}
              {!provider && <option>No provider</option>}
            </select>
          </div>
          <select aria-label="Task" value={job?.id ?? ""} onChange={(e) => setJob(e.target.value)}>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.id} · {j.title}
              </option>
            ))}
            {!job && <option>No ready work</option>}
          </select>
          <div className="well-row">
            {(["launch", "launch-auto"] as const).map((operation) => (
              <button
                key={operation}
                disabled={
                  pending ||
                  !provider ||
                  !job ||
                  !seat ||
                  !(operation === "launch" ? options.includes(seat) : options.length)
                }
                onClick={() =>
                  job &&
                  provider &&
                  seat &&
                  send({ operation, seat: seat.id, task: job.id, provider: provider.name })
                }
              >
                {operation === "launch" ? "Launch on " + (seat?.id ?? "seat") : "Auto assign"}
              </button>
            ))}
          </div>
          <output>
            {notice || (room.gravity && options[0] ? "Next automatic seat · " + options[0].id : "")}
          </output>
        </aside>
      </div>
    </section>
  );
}
export default {
  id: "control",
  title: "Control Room",
  order: 2,
  View: function ControlRoom() {
    const port = useContext(ControlConnection);
    const [demo, setDemo] = useState<ControlPort | null>(null);
    if (port) return <Well port={port} />;
    if (demo)
      return (
        <div className="relative">
          <div className="flex items-center gap-3 text-sm">
            Simulation · No real workers{" "}
            <button className="min-h-11 underline" onClick={() => setDemo(null)}>
              Exit simulation
            </button>
          </div>
          <Well port={demo} />
        </div>
      );
    return (
      <section>
        <h2 className="text-lg font-semibold">Galaxy Well</h2>
        <p className="my-3">
          Worker connection unavailable. Explore the controls with simulated workers.
        </p>
        <button className="min-h-11 rounded-lg border px-4" onClick={() => setDemo(simulation())}>
          Start simulation
        </button>
      </section>
    );
  },
} satisfies Panel;
