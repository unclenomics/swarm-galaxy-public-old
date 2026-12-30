import type { BrowserWindow, Rectangle, Screen } from "electron";
import type { GalaxyChatView, GalaxyPlacement } from "../settings/DesktopAppSettings.ts";
import { GALAXY_DISPLAYS_CHANNEL, WINDOW_FULLSCREEN_STATE_CHANNEL } from "../ipc/channels.ts";

type View = GalaxyPlacement["view"];
type Monitor = { readonly id: number; readonly workArea: Rectangle };
const order: readonly View[] = ["galaxy", "chat", "backlog"];

/** What a window of the workspace shows. Saved places stay keyed by these names. */
export function galaxyView(name: string): GalaxyChatView | "backlog" | undefined {
  if (name === "sg-workspace-backlog" || name.startsWith("sg-workspace-backlog-")) return "backlog";
  if (name !== "sg-workspace-chat" && !name.startsWith("sg-workspace-chat-")) return undefined;
  const id = name.split("~")[1];
  return id === undefined ? "chat" : `chat:${id}`;
}

/** What a window is remembered as, including a chat in a small window of its own. */
export function placementView(name: string): Exclude<View, "galaxy"> | undefined {
  const thread = /^t3-thread-popout:\d+:(.+)$/.exec(name)?.[1];
  return thread === undefined ? galaxyView(name) : `thread:${thread}`;
}

const isThread = (view: View) => view.startsWith("thread:");
/** A Chat window next to the main one. The user can have any number of them. */
const isOtherChat = (view: View) => view.startsWith("chat:");
const isMain = (view: View) => order.includes(view);

/** Each kind has a limit of its own, so many small windows cannot push out the board's place. */
export function keepPlacements(placements: readonly GalaxyPlacement[]): readonly GalaxyPlacement[] {
  const limits = [
    { of: isMain, left: 24 },
    { of: isOtherChat, left: 96 },
    { of: isThread, left: 48 },
  ];
  return placements.filter(({ view }) => limits.some((kind) => kind.of(view) && kind.left-- > 0));
}

/** Gives a Chat window the places another one has. Without any, it goes where it would at first. */
export function copyPlacements(
  placements: readonly GalaxyPlacement[],
  copies: readonly (readonly [from: GalaxyChatView, to: GalaxyChatView])[],
): readonly GalaxyPlacement[] {
  const targets = new Set<View>(copies.map(([, to]) => to));
  return keepPlacements([
    ...copies.flatMap(([from, view]) =>
      placements.filter((p) => p.view === from).map((p) => ({ ...p, view })),
    ),
    ...placements.filter((p) => !targets.has(p.view)),
  ]);
}

// The main renderer also owns the React content portaled into named pop-outs.
export function forwardWindowFullscreen(
  source: BrowserWindow,
  renderer: BrowserWindow,
  frameName?: string,
): void {
  const send = (fullscreen: boolean) => {
    if (!renderer.isDestroyed()) {
      renderer.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, fullscreen, frameName);
    }
  };
  source.on("enter-full-screen", () => send(true));
  source.on("leave-full-screen", () => send(false));
  if (source.isFullScreen()) send(true);
}

export function galaxyScreens(screens: readonly Monitor[]) {
  return screens
    .filter(({ workArea: a }) => a?.width > 0 && a.height > 0)
    .sort((a, b) => a.workArea.x - b.workArea.x || a.workArea.y - b.workArea.y || a.id - b.id)
    .slice(0, 3);
}

// Electron supplies both window bounds and work areas in DIP, including on mixed-DPI desktops.
function key(screens: readonly Monitor[]) {
  return screens
    .map((d) => d.id)
    .sort((a, b) => a - b)
    .join(",");
}

export function rememberGalaxyWindow(
  view: View,
  screens: readonly Monitor[],
  display: Monitor,
  bounds: Rectangle,
  maximized: boolean,
): GalaxyPlacement {
  const a = display.workArea;
  return {
    view,
    displays: key(screens),
    displayId: display.id,
    maximized,
    x: (bounds.x - a.x) / a.width,
    y: (bounds.y - a.y) / a.height,
    width: bounds.width / a.width,
    height: bounds.height / a.height,
  };
}

/** Shrinks and moves a window the least needed to show all of it. */
export function fitGalaxyWindow(bounds: Rectangle, area: Rectangle): Rectangle {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    x: Math.max(area.x, Math.min(area.x + area.width - width, bounds.x)),
    y: Math.max(area.y, Math.min(area.y + area.height - height, bounds.y)),
    width,
    height,
  };
}

export function locateGalaxyWindow(
  view: View,
  screens: readonly Monitor[],
  placements: readonly GalaxyPlacement[],
  /** The monitors with another window of the workspace on them. */
  occupied: readonly number[] = [],
) {
  const arranged = placements.filter((p) => p.displays === key(screens));
  const saved = arranged.find((p) => p.view === view);
  const preferred = screens.find((d) => d.id === saved?.displayId);
  // Another Chat window has no usual monitor: it takes a free one, or lies over the main chats.
  const index = isMain(view) ? order.indexOf(view) : 1;
  const usual = screens[index % screens.length];
  // Open a new window on a monitor the user has not already given to another one.
  const taken = (d: Monitor | undefined) =>
    isMain(view)
      ? arranged.some((p) => isMain(p.view) && p.displayId === d?.id)
      : occupied.some((id) => id === d?.id);
  const free = screens.find((display) => !occupied.includes(display.id));
  const requested = preferred ?? (taken(usual) ? (screens.find((d) => !taken(d)) ?? usual) : usual);
  // A saved position can be occupied after dragging a different screen there.
  const target =
    isMain(view) && requested && occupied.includes(requested.id) && free ? free : requested;
  if (!target) return undefined;
  const a = target.workArea;
  if (view === "chat" && screens.length === 1 && !saved) {
    // Sharing the only monitor: a full-height column on the right leaves the board in view.
    const width = Math.min(a.width, Math.max(400, Math.min(560, Math.round(a.width * 0.4))));
    return {
      bounds: { x: a.x + a.width - width, y: a.y, width, height: a.height },
      maximized: false,
    };
  }
  // Keep a displaced window's title bar accessible, even with just one screen left.
  const inset = isMain(view)
    ? index >= screens.length
      ? 40 * index
      : 0
    : 40 * occupied.filter((id) => id === target.id).length;
  const width = Math.min(
    a.width,
    Math.max(400, Math.round(saved ? a.width * saved.width : a.width - 2 * inset)),
  );
  const height = Math.min(
    a.height,
    Math.max(360, Math.round(saved ? a.height * saved.height : a.height - 2 * inset)),
  );
  const x =
    a.x + Math.max(0, Math.min(a.width - width, Math.round(saved ? a.width * saved.x : inset)));
  const y =
    a.y + Math.max(0, Math.min(a.height - height, Math.round(saved ? a.height * saved.y : inset)));
  return { bounds: { x, y, width, height }, maximized: saved?.maximized ?? false };
}

export function watchGalaxyWindows(
  main: BrowserWindow,
  screen: Screen,
  initial: readonly GalaxyPlacement[],
  save: (placements: readonly GalaxyPlacement[]) => void,
  schedule: (ms: number, task: () => void) => () => void,
) {
  const windows = new Map<View, BrowserWindow>();
  let placements = initial;
  function readScreens() {
    try {
      return galaxyScreens(screen.getAllDisplays());
    } catch {
      return [];
    }
  }
  let screens = readScreens();
  const notify = () => {
    if (!main.isDestroyed())
      main.webContents.send(GALAXY_DISPLAYS_CHANNEL, Math.max(1, screens.length));
  };
  main.webContents.on("dom-ready", notify);

  let changed: (() => void) | undefined;
  const pending = new Map<View, () => void>();
  const deferred = new Set<View>();
  function cancel(view: View) {
    pending.get(view)?.();
    pending.delete(view);
  }
  /** The monitors that have another window on them. */
  function occupiedBeside(view: View) {
    return [...windows].flatMap(([other, win]) =>
      other === view || isThread(other) || win.isDestroyed()
        ? []
        : [screen.getDisplayMatching(win.getBounds()).id],
    );
  }
  const isPlaced = (view: View) =>
    placements.some((p) => p.view === view && p.displays === key(screens));
  function fit(win: BrowserWindow) {
    // A smaller or more scaled monitor would leave the message box below the screen.
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen() || win.isMaximized()) return;
    const bounds = win.getBounds();
    const fitted = fitGalaxyWindow(bounds, screen.getDisplayMatching(bounds).workArea);
    if (JSON.stringify(fitted) !== JSON.stringify(bounds)) win.setBounds(fitted);
  }
  function place(view: View, win: BrowserWindow, isNew = false) {
    cancel(view);
    if (win.isDestroyed()) return;
    if (win.isMinimized() || win.isFullScreen()) {
      deferred.add(view);
      return;
    }
    deferred.delete(view);
    // The only monitor's main window stays as the user sized it. A small window, and another Chat
    // window that is open already, stay where they are when these monitors are new to them.
    const stays =
      view === "galaxy" ? screens.length === 1 : isThread(view) || (isOtherChat(view) && !isNew);
    if (stays && !isPlaced(view)) {
      fit(win);
      return;
    }
    const target = locateGalaxyWindow(view, screens, placements, occupiedBeside(view));
    if (!target) return;
    if (win.isMaximized()) win.unmaximize();
    win.setBounds(target.bounds);
    if (target.maximized) win.maximize();
    cancel(view);
    // Its first place depends on what else is open, which can be different next time.
    if (isOtherChat(view) && !isPlaced(view)) remember(view, win);
  }
  function setPlacements(next: readonly GalaxyPlacement[]) {
    placements = keepPlacements(next);
    save(placements);
  }
  function remember(view: View, win: BrowserWindow) {
    cancel(view);
    if (
      changed ||
      deferred.has(view) ||
      win.isDestroyed() ||
      win.isMinimized() ||
      win.isFullScreen()
    )
      return;
    const bounds = win.getBounds();
    const display = screen.getDisplayMatching(bounds);
    if (!screens.some((d) => d.id === display.id)) return;
    const normal = win.isMaximized() ? win.getNormalBounds() : bounds;
    const saved = rememberGalaxyWindow(view, screens, display, normal, win.isMaximized());
    const rest = placements.filter((p) => p.view !== view || p.displays !== saved.displays);
    setPlacements([saved, ...rest]);
  }
  function register(view: View, win: BrowserWindow) {
    windows.set(view, win);
    place(view, win, true);
    const moved = () => {
      cancel(view);
      if (!changed)
        pending.set(
          view,
          schedule(350, () => {
            pending.delete(view);
            remember(view, win);
          }),
        );
    };
    const restored = () => {
      if (deferred.has(view)) setImmediate(() => place(view, win));
    };
    win.on("move", moved);
    win.on("resize", moved);
    win.on("maximize", moved);
    win.on("unmaximize", moved);
    win.on("restore", restored);
    win.on("leave-full-screen", restored);
    win.on("close", () => {
      if (pending.has(view)) remember(view, win);
    });
    win.once("closed", () => {
      if (windows.get(view) !== win) return;
      cancel(view);
      deferred.delete(view);
      windows.delete(view);
    });
  }
  const displaysChanged = () => {
    // A Windows rotation or unplug can move the windows before the final metrics arrive.
    for (const view of windows.keys()) cancel(view);
    changed?.();
    changed = schedule(150, () => {
      changed = undefined;
      const next = readScreens();
      if (next.length === 0) return;
      const previousCount = screens.length;
      screens = next;
      // The other Chat windows take what the main windows leave free.
      for (const [view, win] of windows) if (isMain(view)) place(view, win);
      for (const [view, win] of windows) if (!isMain(view)) place(view, win);
      if (!windows.has("galaxy")) fit(main);
      if (previousCount !== screens.length) notify();
    });
  };
  screen.on("display-added", displaysChanged);
  screen.on("display-removed", displaysChanged);
  screen.on("display-metrics-changed", displaysChanged);
  main.on("close", () => {
    // The main window destroys its pop-outs without sending them a close event.
    for (const [view, win] of windows) {
      if (pending.has(view)) remember(view, win);
    }
  });
  main.once("closed", () => {
    changed?.();
    for (const view of pending.keys()) cancel(view);
    screen.off("display-added", displaysChanged);
    screen.off("display-removed", displaysChanged);
    screen.off("display-metrics-changed", displaysChanged);
  });
  return {
    register: (frameName: string, child: BrowserWindow) => {
      const view = placementView(frameName);
      if (!view) return;
      if (!isThread(view) && !windows.has("galaxy")) register("galaxy", main);
      register(view, child);
    },
    copy: (copies: Parameters<typeof copyPlacements>[1]) => {
      for (const [view, win] of windows) if (pending.has(view)) remember(view, win);
      setPlacements(copyPlacements(placements, copies));
      for (const [, view] of copies) {
        const win = windows.get(view);
        if (win) place(view, win, true);
      }
    },
  };
}
