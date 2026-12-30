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
  type AudioOutput,
  type Control,
  type DevicePort,
} from "../../../../../../../packages/contracts/src/galaxy/board/devices/index";
import { createPlayer, type DeviceAudioPlayer } from "./music";
import "./devices.css";

export const DevicesConnection = createContext<DevicePort | null>(null);

const SIM_SHOT_DATA_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 800"><rect width="1280" height="800" fill="#101623"/><rect width="1280" height="72" fill="#162236"/><rect y="72" width="1280" height="4" fill="#38bdf8"/><rect x="44" y="112" width="572" height="624" rx="18" fill="#192437" stroke="#536886" stroke-width="3"/><rect x="664" y="112" width="572" height="624" rx="18" fill="#192437" stroke="#536886" stroke-width="3"/><text x="72" y="48" fill="#8bdfff" font-family="system-ui" font-size="26" font-weight="700">SIMULATION SNAPSHOT · 1280x800</text></svg>',
  );

function simulation(): DevicePort {
  let current = initialDevices();
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    shotUrl: () => (current.capture !== null ? SIM_SHOT_DATA_URL : null),
    unavailable: () => "",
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

function isEditableElement(element: Element | null): boolean {
  if (!element) return false;
  const tag = element.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return element instanceof HTMLElement && element.isContentEditable;
}

const emptyString = () => "";
const emptyShot = () => null;

function Devices({ port, demo }: { port: DevicePort; demo: boolean }) {
  const gt = useGT();
  const state = useSyncExternalStore(port.subscribe, port.read);
  const shotUrl = useSyncExternalStore(port.subscribe, port.shotUrl ?? emptyShot);
  const unavailable = useSyncExternalStore(port.subscribe, port.unavailable ?? emptyString);
  const root = useRef<HTMLElement>(null);
  const powerButton = useRef<HTMLButtonElement>(null);
  const player = useRef<DeviceAudioPlayer | null>(null);
  const wasAsleep = useRef(state.suspended);
  const [playing, setPlaying] = useState(false);
  const [output, setOutput] = useState<AudioOutput>("speakers");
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

  async function togglePlay() {
    try {
      const audio = (player.current ??= createPlayer());
      audio.route(output);
      if (playing) await audio.pause();
      else await audio.play();
      setPlaying(!playing);
      report("");
    } catch {
      report(gt`Audio unavailable. Check browser playback permissions.`);
    }
  }

  function selectOutput(next: AudioOutput) {
    setOutput(next);
    player.current?.route(next);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Pause audio on suspend and keep focus valid across suspend/wake transitions.
  useEffect(() => {
    if (asleep && player.current) {
      void player.current.pause();
      setPlaying(false);
    }
    if (wasAsleep.current !== asleep) {
      wasAsleep.current = asleep;
      const area = root.current;
      const active = document.activeElement;
      const activeDisabled = active instanceof HTMLButtonElement && active.disabled;
      if (
        area &&
        !isEditableElement(active) &&
        (activeDisabled || active === document.body || active === document.documentElement)
      ) {
        powerButton.current?.focus();
      }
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
      if (
        !area ||
        isEditableElement(active) ||
        (active !== document.body && active !== document.documentElement && !area.contains(active))
      )
        return;
      sequence = data.seq;
      if (data.action === "hotkey:l1") {
        setZoom((currentZoom) => !currentZoom);
        return;
      }
      const buttons = [...area.querySelectorAll<HTMLButtonElement>("button:enabled")].filter(
        (button) => button.getClientRects().length > 0,
      );
      const index = buttons.findIndex((button) => button === active);
      if (data.action === "hotkey:x" && index >= 0) {
        buttons[index]?.click();
        return;
      }
      if (data.action === "back") {
        area.focus();
        return;
      }
      const step =
        data.action === "subtab-next" || data.action === "hotkey:dd"
          ? 1
          : data.action === "subtab-prev" || data.action === "hotkey:du"
            ? -1
            : 0;
      if (step && buttons.length > 0) {
        buttons[index < 0 ? 0 : (index + step + buttons.length) % buttons.length]?.focus();
      }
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

  const outputLabel =
    output === "wired"
      ? gt`Wired headphones`
      : output === "bluetooth"
        ? gt`Bluetooth headphones`
        : gt`Deck speakers`;

  const outputChoices: [AudioOutput, string][] = [
    ["speakers", gt`Deck speakers`],
    ["wired", gt`Wired headphones`],
    ["bluetooth", gt`Bluetooth headphones`],
  ];

  const actions: [Control, string][] = [
    ["drive-queue", gt`Queue drive · ${state.queue}`],
    ["find", gt`Find Deck`],
    ["film", state.filming ? gt`Stop film` : gt`Film`],
    ["qa", gt`Check display`],
    ["shot", gt`Snapshot`],
    ["pull", gt`Pull snapshot`],
  ];

  return (
    <section
      ref={root}
      tabIndex={-1}
      aria-label={gt`Devices`}
      data-sg-devices=""
      data-zoom={zoom}
      data-mode={demo ? "simulation" : "connected"}
    >
      <header>
        <div>
          <small>{demo ? gt`SIMULATION · VIRTUAL DEVICES` : gt`DEVICES`}</small>
          <h2>
            {state.mascot && <span aria-hidden="true">✦ </span>}
            <T>Steam Deck</T>
          </h2>
          <span>
            {asleep
              ? gt`Suspended`
              : !state.online
                ? gt`Offline`
                : state.docked
                  ? gt`Docked`
                  : gt`Handheld`}{" "}
            · {state.phone ? gt`Phone connected` : gt`Phone offline`}
          </span>
        </div>
        <div data-sg-header-actions="">
          <button ref={powerButton} type="button" onClick={() => send(asleep ? "wake" : "suspend")}>
            {asleep ? gt`Wake` : gt`Suspend`}
          </button>
          <button type="button" disabled={asleep} onClick={() => send("minimize")}>
            {state.minimized ? gt`Restore` : gt`Minimize`}
          </button>
        </div>
      </header>
      {unavailable && (
        <p role="alert" data-sg-alert="">
          {unavailable}
        </p>
      )}
      {!state.minimized && (
        <div data-sg-device-grid="">
          <article>
            <h3>
              <T>Music</T>
            </h3>
            <p>
              <T>Orbit · 4 second sample loop</T>
            </p>
            <div data-sg-controls="">
              <button type="button" data-sg-play="" disabled={asleep} onClick={togglePlay}>
                {playing ? gt`Pause` : gt`Play`}
              </button>
            </div>
            <div role="group" aria-label={gt`Audio output`} data-sg-outputs="">
              {outputChoices.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  disabled={asleep}
                  aria-pressed={output === key}
                  onClick={() => selectOutput(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <p data-sg-audio-status="">
              {playing ? gt`Playing` : gt`Paused`} · {outputLabel} · <T>Virtual output</T>
            </p>
            {output === "bluetooth" && (
              <p data-sg-hint="">
                <T>
                  Bluetooth pairing guide: hold headset pair mode until the LED pulses blue, then
                  pick Virtual Headset in Deck audio settings.
                </T>
              </p>
            )}
          </article>
          <article>
            <h3>
              <T>Deck controls</T>
            </h3>
            <div data-sg-controls="">
              {actions.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  disabled={(asleep && key !== "find") || (key === "pull" && !state.capture)}
                  onClick={() => send(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            {shotUrl && !asleep && (
              <figure data-sg-shot="">
                <img src={shotUrl} alt={gt`Steam Deck snapshot`} width={1280} height={800} />
                <figcaption>
                  <T>Deck snapshot · 1280×800</T>
                </figcaption>
              </figure>
            )}
          </article>
          <article>
            <h3>
              <T>Workspace</T>
            </h3>
            <div data-sg-controls="">
              <button type="button" disabled={asleep} onClick={() => send("dock")}>
                {state.docked ? gt`Undock` : gt`Dock`}
              </button>
              <button type="button" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
                {zoom ? gt`Reset size` : gt`Magnify`}
              </button>
              <button type="button" disabled={asleep} onClick={() => send("dictation")}>
                {state.dictating ? gt`Finish dictation` : gt`Dictate`}
              </button>
              <button type="button" disabled={asleep} onClick={() => send("mascot")}>
                {state.mascot ? gt`Hide mascot` : gt`Show mascot`}
              </button>
              <button type="button" disabled={asleep} onClick={() => send("phone")}>
                {state.phone ? gt`Disconnect phone` : gt`Connect phone`}
              </button>
            </div>
          </article>
        </div>
      )}
      <p role="status" data-sg-status="">
        {error || state.message}
        {state.queuedJobs.length > 0 ? ` · ${gt`Queued:`} ${state.queuedJobs.join(", ")}` : ""}
      </p>
      <small>
        <T>L2 / R2 · Move focus · X · Select · B · Back · L1 · Magnify</T>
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
      <section data-sg-devices="" data-mode="unconnected">
        <h2>
          <T>Devices</T>
        </h2>
        <p>
          <T>
            No device host connected. Try the Deck controls with virtual devices and sample audio.
          </T>
        </p>
        <button type="button" onClick={() => setDemo(simulation())}>
          <T>Start simulation</T>
        </button>
      </section>
    );
  return (
    <div data-sg-devices-sim="">
      <Devices port={demo} demo />
      <button type="button" data-sg-exit-sim="" onClick={() => setDemo(null)}>
        <T>Exit simulation</T>
      </button>
    </div>
  );
}

const deviceTitle = "Devices";
export default { id: "devices", title: deviceTitle, order: 60, View } satisfies Panel;
