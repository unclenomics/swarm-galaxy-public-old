import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthInteraction } from "@t3tools/contracts/providerSetup";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import {
  announceProviders,
  type FakeDriver,
  installFakeEnvironment,
} from "../../../test/fakeEnvironment";
import { minutesFromNow } from "../../../test/needsYouExamples";
import { practiceSignIns } from "../../../test/practiceSignIns";
import { render } from "../../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarProvider } from "../ui/sidebar";
import { GalaxyNeedsYou, NeedsYouButton } from "./GalaxyNeedsYou";
import { parseNeedsYouBoardMessage } from "./galaxyNeedsYouBoard";
import { useNeedsYouList } from "./needsYouState";
import { askForSignIns, signInRunsAtom, stopSignInAll } from "./providerSignIns";

const local = vi.hoisted(() => ({
  mode: "server" as "server" | "client",
  open: vi.fn<(url: string) => Promise<void>>(),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is a fake edge, and everything above it is the app's own
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the page and its server share this computer, and a test needs one that is elsewhere
vi.mock(import("../settings/providerSignInRouting"), async (original) => ({
  ...(await original()),
  readProviderAuthCallbackMode: () => local.mode,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- a test must not open a real page
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: () => ({ shell: { openExternal: local.open } }) as never,
}));

const CODEX_PAGE =
  "https://auth.openai.com/oauth/authorize?response_type=code&state=practice-state-1&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback";
const CODEX_CODE_PAGE = "https://auth.openai.com/codex/device";
const CLAUDE_PAGE = "https://claude.ai/oauth/authorize?code=true&state=practice-state-2";
const MUSE_PAGE = "https://auth.meta.com/oauth/device/?code=ABCD-1234";

const provider = (instanceId: string, driver: string, auth: Record<string, unknown>) => ({
  instanceId,
  driver,
  displayName: instanceId,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth,
  checkedAt: "2026-03-17T19:12:28.000Z",
  models: [],
  setup: { canAuthenticate: true, canInstall: false },
});
const OUT = { status: "unauthenticated" };
const IN = { status: "authenticated" };
const inDays = (days: number) => DateTime.formatIso(minutesFromNow(days * 24 * 60));

const browserPage = (url: string, more: Record<string, unknown> = {}): ProviderAuthInteraction => ({
  type: "browser",
  id: "browser",
  url,
  requiresConsent: false,
  ...more,
});

const until = <T,>(check: () => T) => vi.waitFor(check, { timeout: 15_000 });
const cardOf = (instanceId: string) =>
  document.querySelector<HTMLElement>(`[data-needs-you-card$=":${CSS.escape(instanceId)}"]`);
const inCard = (instanceId: string) => page.elementLocator(cardOf(instanceId)!);
const press = (instanceId: string, name: string) =>
  userEvent.click(inCard(instanceId).getByRole("button", { name, exact: true }));
const shownCount = () =>
  document.querySelector<HTMLElement>("[data-needs-you-button] [data-needs-you-count]")!.dataset
    .needsYouCount;

async function showList(providers: ReadonlyArray<unknown>) {
  await page.viewport(1280, 800);
  localStorage.clear();
  local.mode = "server";
  local.open.mockReset().mockResolvedValue(undefined);
  const stack = new AsyncDisposableStack();
  const signIns = stack.use(practiceSignIns());
  stack.use(installFakeEnvironment([], { providers }));
  announceProviders(providers);
  useNeedsYouList.getState().setOpen(true);
  stack.defer(() => useNeedsYouList.getState().setOpen(false));
  stack.defer(() => {
    stopSignInAll();
    appAtomRegistry.set(signInRunsAtom, new Map());
  });
  stack.use(
    await render(
      <AppAtomRegistryProvider>
        <SharedTooltipProvider>
          <SidebarProvider>
            <div className="dark relative h-dvh w-dvw bg-background">
              <NeedsYouButton />
              <GalaxyNeedsYou side="right" onOpenChat={() => undefined} />
            </div>
            <ConfirmDialogHost />
          </SidebarProvider>
        </SharedTooltipProvider>
      </AppAtomRegistryProvider>,
    ),
  );
  return Object.assign(signIns, { [Symbol.asyncDispose]: () => stack.disposeAsync() });
}

/** The desktop app, which can listen where the page sends its answer. */
function withDesktop(receive: (url: string) => Promise<string>) {
  const before = window.desktopBridge;
  const bridge = {
    receiveProviderAuthCallback: vi.fn(receive),
    cancelProviderAuthCallback: vi.fn(() => Promise.resolve()),
  };
  window.desktopBridge = bridge as never;
  local.mode = "client";
  return Object.assign(bridge, {
    [Symbol.dispose]: () => {
      if (before === undefined) delete window.desktopBridge;
      else window.desktopBridge = before;
    },
  });
}

it("signs a computer in with one press, and takes the card off", async () => {
  await using app = await showList([provider("codex", "codex", OUT)]);
  await until(() => expect(cardOf("codex")).not.toBeNull());
  expect(shownCount()).toBe("1");
  expect(cardOf("codex")!.textContent).toContain("is signed out.");

  await press("codex", "Sign in");
  await until(() => expect(app.starts).toHaveLength(1));
  expect(app.starts[0]).toEqual({ instanceId: "codex", callbackMode: "server" });
  app.shows("codex", browserPage(CODEX_PAGE));
  await until(() => expect(local.open).toHaveBeenCalledExactlyOnceWith(CODEX_PAGE));
  await expect.element(inCard("codex").getByText(/The rest happens by itself/)).toBeVisible();

  app.set("codex", { phase: "succeeded", interaction: null });
  await expect.element(inCard("codex").getByText("Signed in.")).toBeVisible();
  announceProviders([provider("codex", "codex", IN)]);
  await until(() => expect(cardOf("codex")).toBeNull());
  expect(shownCount()).toBe("0");
  expect(app.cancelled).toEqual([]);
});

it("passes the page's answer on to a computer without a browser", async () => {
  await using app = await showList([provider("codex", "codex", OUT)]);
  await until(() => expect(cardOf("codex")).not.toBeNull());
  const answer = "http://localhost:1455/auth/callback?code=practice&state=practice-state-1";
  using desktop = withDesktop(() => Promise.resolve(answer));

  await press("codex", "Sign in");
  await until(() => expect(app.starts).toHaveLength(1));
  expect(app.starts[0]).toMatchObject({ callbackMode: "client", catchesCallback: true });
  app.shows("codex", browserPage(CODEX_PAGE, { acceptsCallback: true }));
  await until(() =>
    expect(app.completed).toEqual([{ instanceId: "codex", flowId: "flow-1", callbackUrl: answer }]),
  );
  expect(desktop.receiveProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(CODEX_PAGE);
  // The desktop app opens the page itself, and there is nothing to paste.
  expect(local.open).not.toHaveBeenCalled();
  expect(cardOf("codex")!.querySelector("input")).toBeNull();
});

it("asks for a code instead when this computer cannot take the answer", async () => {
  await using app = await showList([provider("codex", "codex", OUT)]);
  await until(() => expect(cardOf("codex")).not.toBeNull());
  using _desktop = withDesktop(() => Promise.reject(new Error("port in use")));

  await press("codex", "Sign in");
  await until(() => expect(app.starts).toHaveLength(1));
  app.shows("codex", browserPage(CODEX_PAGE, { acceptsCallback: true }));
  await until(() => expect(app.starts).toHaveLength(2));
  expect(app.cancelled).toEqual(["flow-1"]);
  expect(app.starts[1]).toEqual({ instanceId: "codex", callbackMode: "client" });
  app.shows("codex", {
    type: "deviceCode",
    id: "deviceCode",
    url: CODEX_CODE_PAGE,
    userCode: "WXYZ-9876",
  });
  await expect.element(inCard("codex").getByText("WXYZ-9876")).toBeVisible();
  // The page would cover the code, so it waits for the press that copies it.
  expect(local.open).not.toHaveBeenCalled();
  await press("codex", "Copy the code and open the page");
  await until(() => expect(local.open).toHaveBeenCalledExactlyOnceWith(CODEX_CODE_PAGE));
});

it("never opens a link to another site", async () => {
  await using app = await showList([provider("muse", "muse", OUT)]);
  await until(() => expect(cardOf("muse")).not.toBeNull());
  await press("muse", "Sign in");
  await until(() => expect(app.starts).toHaveLength(1));
  app.shows("muse", {
    type: "deviceCode",
    id: "deviceCode",
    url: "https://auth.meta.com.example.com/oauth/device/?code=ABCD-1234",
    userCode: "ABCD-1234",
  });
  await expect.element(inCard("muse").getByText(/was not opened/)).toBeVisible();
  await until(() => expect(app.cancelled).toEqual(["flow-1"]));
  expect(local.open).not.toHaveBeenCalled();
  expect(cardOf("muse")!.innerHTML).not.toContain("example.com");

  // A fresh link, from the service itself this time.
  await press("muse", "Try again");
  await until(() => expect(app.starts).toHaveLength(2));
  app.shows("muse", {
    type: "deviceCode",
    id: "deviceCode",
    url: MUSE_PAGE,
    userCode: "ABCD-1234",
  });
  await until(() => expect(local.open).toHaveBeenCalledExactlyOnceWith(MUSE_PAGE));
  await expect.element(inCard("muse").getByText("ABCD-1234")).toBeVisible();
});

it("sends a pasted code at once and does not keep it", async () => {
  await using app = await showList([provider("claudeAgent", "claudeAgent", OUT)]);
  await until(() => expect(cardOf("claudeAgent")).not.toBeNull());
  await press("claudeAgent", "Sign in");
  await until(() => expect(app.starts).toHaveLength(1));
  app.shows(
    "claudeAgent",
    browserPage(CLAUDE_PAGE, { acceptsCallback: true, callbackKind: "code" }),
  );
  const field = await until(() => {
    const input = cardOf("claudeAgent")!.querySelector("input");
    expect(input).not.toBeNull();
    return input!;
  });
  app.refuseAnswers();
  const paste = (text: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text", text);
    field.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  };
  paste(" practice-code#practice-state ");
  await until(() =>
    expect(app.completed).toEqual([
      {
        instanceId: "claudeAgent",
        flowId: "flow-1",
        callbackUrl: "practice-code#practice-state",
      },
    ]),
  );
  await expect
    .element(inCard("claudeAgent").getByRole("alert"))
    .toHaveTextContent("That code did not work.");
  expect(field.value).toBe("");
});

it("answers a computer that asks for the code in a field of its own", async () => {
  await using app = await showList([provider("antigravity", "antigravity", OUT)]);
  await until(() => expect(cardOf("antigravity")).not.toBeNull());
  await press("antigravity", "Sign in");
  await until(() => expect(app.starts).toHaveLength(1));
  const url = "https://accounts.google.com/o/oauth2/v2/auth?state=practice";
  app.set("antigravity", {
    phase: "waiting",
    authorizationUrl: url,
    interaction: {
      type: "credentials",
      id: "flow-1",
      fields: [{ name: "code", label: "Code", secret: false }],
    },
  });
  await until(() => expect(local.open).toHaveBeenCalledExactlyOnceWith(url));
  await userEvent.fill(inCard("antigravity").getByLabelText(/Paste the code/), "practice-code");
  await press("antigravity", "Send");
  await until(() =>
    expect(app.answered).toEqual([
      {
        instanceId: "antigravity",
        flowId: "flow-1",
        interactionId: "flow-1",
        response: { type: "credentials", values: { code: "practice-code" } },
      },
    ]),
  );
});

it("signs all of them in one after another, past one that fails", async () => {
  const names = ["codex", "codex_b", "codex_c"];
  await using app = await showList(names.map((name) => provider(name, "codex", OUT)));
  await until(() => expect(cardOf("codex_c")).not.toBeNull());
  await userEvent.click(page.getByRole("button", { name: "Sign in all" }));
  await until(() => expect(app.starts).toHaveLength(1));
  await expect.element(page.getByText("2 more sign-ins after this one")).toBeVisible();
  await expect.element(inCard("codex_c").getByText("Waits for its turn.")).toBeVisible();

  app.set("codex", { phase: "failed", message: "Sign-in expired. Start again." });
  await until(() => expect(app.starts).toHaveLength(2));
  await expect
    .element(inCard("codex").getByRole("alert"))
    .toHaveTextContent("Sign-in expired. Start again.");
  app.shows("codex_b", browserPage(CODEX_PAGE));
  await until(() => expect(local.open).toHaveBeenCalledTimes(1));
  expect(app.starts).toHaveLength(2);
  app.set("codex_b", { phase: "succeeded", interaction: null });
  await until(() => expect(app.starts).toHaveLength(3));
  expect(app.starts.map((start) => start.instanceId)).toEqual(names);

  await press("codex_c", "Cancel");
  await until(() => expect(app.cancelled).toContain("flow-3"));
  await expect
    .element(inCard("codex_c").getByRole("button", { name: "Sign in", exact: true }))
    .toBeVisible();
});

it("warns a week before a sign-in ends, and can put it off for a day", async () => {
  await using _app = await showList([
    provider("claudeAgent", "claudeAgent", { ...IN, signInEndsAt: inDays(6) }),
    provider("claude_later", "claudeAgent", { ...IN, signInEndsAt: inDays(8) }),
  ]);
  await until(() => expect(cardOf("claudeAgent")).not.toBeNull());
  expect(cardOf("claudeAgent")!.textContent).toContain("Workers there stop then.");
  expect(cardOf("claude_later")).toBeNull();
  await press("claudeAgent", "Not today");
  await until(() => expect(cardOf("claudeAgent")).toBeNull());
  expect(shownCount()).toBe("0");
});

it("names a signed-out provider once, and keeps a line for one put off", async () => {
  await using _app = await showList([
    provider("codex", "codex", OUT),
    provider("cursor", "cursor", OUT),
  ]);
  await until(() => expect(cardOf("codex")).not.toBeNull());
  const lines = () =>
    document.querySelector("[data-needs-you-notices]")?.textContent.match(/is signed out on/gu)
      ?.length ?? 0;
  // The one that signs in elsewhere has no card.
  await until(() => expect(lines()).toBe(1));
  await press("codex", "Not today");
  await until(() => expect(lines()).toBe(2));
});

it("shows every computer of a provider the board asks for, and starts the only one", async () => {
  await using app = await showList([
    provider("codex", "codex", IN),
    provider("codex_b", "codex", OUT),
    provider("muse", "muse", IN),
    { ...provider("codex_off", "codex", OUT), enabled: false },
  ]);
  await until(() => expect(cardOf("codex_b")).not.toBeNull());
  expect(cardOf("codex")).toBeNull();

  const message = parseNeedsYouBoardMessage({ type: "sg-sign-in-open", driver: "codex" }, 0);
  expect(message).toEqual({ type: "sg-sign-in-open", driver: "codex" });
  expect(parseNeedsYouBoardMessage({ type: "sg-sign-in-open", driver: "other" }, 0)).toBeNull();
  askForSignIns(ProviderDriverKind.make("codex"));
  await until(() => expect(cardOf("codex")).not.toBeNull());
  expect(cardOf("codex")!.textContent).toContain("is signed in.");
  expect(cardOf("codex_off")).toBeNull();
  // One that works is there to press, and does not count.
  expect(shownCount()).toBe("1");
  await until(() => expect(app.starts.map((start) => start.instanceId)).toEqual(["codex_b"]));

  askForSignIns(ProviderDriverKind.make("muse"));
  await until(() => expect(cardOf("muse")).not.toBeNull());
  expect(app.starts).toHaveLength(1);
  askForSignIns(ProviderDriverKind.make("antigravity"));
  await expect.element(page.getByText(/No connected computer can sign in to/)).toBeVisible();
});
