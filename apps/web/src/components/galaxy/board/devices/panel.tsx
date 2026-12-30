import { T, useGT } from "gt-react";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Panel } from "../BoardShell";
import {
  initialDevices,
  transition,
  type Control,
  type DevicePort,
} from "../../../../../../../packages/contracts/src/galaxy/board/devices/index";
import { createPlayer } from "./music";
import "./devices.css";

export const DevicesConnection = createContext<DevicePort | null>(null);

function simulation(): DevicePort {
  let current = initialDevices();
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async send(action, revision) {
      current = transition(current, action, revision, Date.now());
      for (const listener of listeners) listener();
    },
  };
}

function Devices({ port, demo }: { port: DevicePort; demo: boolean }) {
  const gt = useGT();
  const state = useSyncExternalStore(port.subscribe, port.read);
  const root = useRef<HTMLElement>(null);
  const player = useRef<ReturnType<typeof createPlayer> | null>(null);
  const [playing, setPlaying] = useState(false);
  const [phones, setPhones] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [error, report] = useState("");
  const lock = useRef(false);
  const asleep = state.suspended;
  async function send(action: Control) {
    if (lock.current) return;
    lock.current = true;
    report("");
    try {
      await port.send(action, state.revision);
    } catch (cause) {
      report(cause instanceof Error ? cause.message : gt`Device unavailable`);
    } finally {
      lock.current = false;
    }
  }
  async function toggle() {
    try {
      const audio = (player.current ??= createPlayer());
      audio.route(phones);
      if (playing) await audio.pause();
      else await audio.play();
      setPlaying(!playing);
      report("");
    } catch {
      report(gt`Audio unavailable. Check browser playback permissions.`);
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Pause the audio graph on host suspend.
  useEffect(() => {
    if (asleep && player.current) {
      void player.current.pause();
      setPlaying(false);
    }
  }, [asleep]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the audio graph and native Deck bridge only while mounted.
  useEffect(() => {
    let sequence = -1;
    function navigate(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== window.parent || document.hidden)
        return;
      const data = event.data;
      if (
        data?.source !== "t3-shell" ||
        data.type !== "sg-deck-action" ||
        !Number.isSafeInteger(data.seq) ||
        data.seq <= sequence
      )
        return;
      const area = root.current;
      const active = document.activeElement;
      if (!area || (active !== document.body && !area.contains(active))) return;
      sequence = data.seq;
      const buttons = [...area.querySelectorAll<HTMLButtonElement>("button:enabled")].filter(
        (button) => button.getClientRects().length,
      );
      const index = buttons.findIndex((button) => button === active);
      if (data.action === "hotkey:x" && index >= 0) buttons[index]?.click();
      if (data.action === "back") area.focus();
      const step =
        data.action === "subtab-next" || data.action === "hotkey:dd"
          ? 1
          : data.action === "subtab-prev" || data.action === "hotkey:du"
            ? -1
            : 0;
      if (step) buttons[index < 0 ? 0 : (index + step + buttons.length) % buttons.length]?.focus();
    }
    function hide() {
      if (document.hidden && player.current) {
        void player.current.pause();
        setPlaying(false);
      }
    }
    window.addEventListener("message", navigate);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("message", navigate);
      document.removeEventListener("visibilitychange", hide);
      void player.current?.close();
      player.current = null;
    };
  }, []);
  const actions: [Control, string][] = [
    ["drive-queue", gt`Queue drive · ${state.queue}`],
    ["find", gt`Find Deck`],
    ["film", state.filming ? gt`Stop film` : gt`Film`],
    ["qa", gt`Check display`],
    ["shot", gt`Snapshot`],
    ["pull", gt`Pull snapshot`],
  ];
  return (
    <section ref={root} tabIndex={-1} aria-label={gt`Devices`} data-sg-devices="" data-zoom={zoom}>
      <header>
        <div>
          <small>{demo ? gt`SIMULATION · VIRTUAL DEVICES` : gt`DEVICES`}</small>
          <h2>
            {state.mascot && <span aria-hidden="true">✦ </span>}
            <T>Steam Deck</T>
          </h2>
          <span>
            {asleep ? gt`Suspended` : state.docked ? gt`Docked` : gt`Handheld`} ·{" "}
            {state.phone ? gt`Phone connected` : gt`Phone offline`}
          </span>
        </div>
        <div>
          <button onClick={() => send(asleep ? "wake" : "suspend")}>
            {asleep ? gt`Wake` : gt`Suspend`}
          </button>
          <button disabled={asleep} onClick={() => send("minimize")}>
            {state.minimized ? gt`Restore` : gt`Minimize`}
          </button>
        </div>
      </header>
      {!state.minimized && (
        <div data-sg-device-grid="">
          <article>
            <h3>
              <T>Music</T>
            </h3>
            <p>
              <T>Orbit · 4 second sample loop</T>
            </p>
            <button data-sg-play="" disabled={asleep} onClick={toggle}>
              {playing ? gt`Pause` : gt`Play`}
            </button>
            <button
              disabled={asleep}
              aria-pressed={phones}
              onClick={() => {
                player.current?.route(!phones);
                setPhones(!phones);
              }}
            >
              {phones ? gt`Headphones` : gt`Speakers`}
            </button>
            <p>
              {playing ? gt`Playing` : gt`Paused`} · <T>Virtual output</T>
            </p>
          </article>
          <article>
            <h3>
              <T>Deck controls</T>
            </h3>
            {actions.map(([key, label]) => (
              <button
                key={key}
                disabled={(asleep && key !== "find") || (key === "pull" && !state.capture)}
                onClick={() => send(key)}
              >
                {label}
              </button>
            ))}
          </article>
          <article>
            <h3>
              <T>Workspace</T>
            </h3>
            <button disabled={asleep} onClick={() => send("dock")}>
              {state.docked ? gt`Undock` : gt`Dock`}
            </button>
            <button aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
              {zoom ? gt`Reset size` : gt`Magnify`}
            </button>
            <button disabled={asleep} onClick={() => send("dictation")}>
              {state.dictating ? gt`Finish dictation` : gt`Dictate`}
            </button>
            <button disabled={asleep} onClick={() => send("mascot")}>
              {state.mascot ? gt`Hide mascot` : gt`Show mascot`}
            </button>
            <button disabled={asleep} onClick={() => send("phone")}>
              {state.phone ? gt`Disconnect phone` : gt`Connect phone`}
            </button>
          </article>
        </div>
      )}
      <p role="status">{error || state.message}</p>
      <small>
        <T>L2 / R2 · Move focus　 X · Select　 B · Back</T>
      </small>
    </section>
  );
}

function View() {
  const port = useContext(DevicesConnection);
  const [demo, setDemo] = useState<DevicePort | null>(null);
  if (port) return <Devices port={port} demo={false} />;
  if (!demo)
    return (
      <section data-sg-devices="">
        <h2>
          <T>Devices</T>
        </h2>
        <p>
          <T>
            No device host connected. Try the Deck controls with virtual devices and sample audio.
          </T>
        </p>
        <button onClick={() => setDemo(simulation())}>
          <T>Start simulation</T>
        </button>
      </section>
    );
  return (
    <>
      <Devices port={demo} demo />
      <button className="min-h-11 underline" onClick={() => setDemo(null)}>
        <T>Exit simulation</T>
      </button>
    </>
  );
}

const deviceTitle = "Devices";
export default { id: "devices", title: deviceTitle, order: 60, View } satisfies Panel;
