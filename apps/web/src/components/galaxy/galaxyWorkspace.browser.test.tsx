import { RegistryProvider } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useState } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { environmentThreadShells } from "../../state/threads";
import { GalaxyChatDock } from "./GalaxyChatDock";
import { GalaxyFpsCounter } from "./GalaxyFpsCounter";

function chat(title: string, updated: number, status: "idle" | "completed", settled = false) {
  return {
    id: title,
    title,
    environmentId: "demo",
    archivedAt: null,
    lineage: { relationshipToParent: null },
    createdAt: `2026-01-0${4 - updated}T10:00:00Z`,
    updatedAt: `2026-01-0${updated}T10:00:00Z`,
    settledOverride: settled ? "settled" : null,
    source: { status, pendingRuntimeRequest: null },
  } as unknown as EnvironmentThreadShell;
}

function DetachedChat() {
  const [draftId, setDraftId] = useState<number | null>(null);
  return (
    <GalaxyChatDock
      overlay={false}
      draftId={draftId}
      onNewChat={() => setDraftId(1)}
      onLeaveDraft={() => {
        setDraftId(null);
        return true;
      }}
      onClose={() => {}}
      onDockWindow={() => {}}
    />
  );
}

it("keeps drafts separate when searching, combining filters and switching chats", async () => {
  const chats = [
    chat("Harbor map", 2, "idle"),
    chat("Harbor lights", 3, "completed"),
    chat("Forest map", 1, "completed", true),
  ];
  const container = document.createElement("div");
  container.className = "h-dvh";
  await page.viewport(1600, 900);
  await using screen = await render(
    <RegistryProvider initialValues={[[environmentThreadShells.visibleThreadShellsAtom, chats]]}>
      <DetachedChat />
    </RegistryProvider>,
    { container },
  );
  const threads = screen.getByRole("region", { name: "Chats" });
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const toggle = button("Chats");
  const draft = screen.getByRole("textbox", { name: "Chat message" });
  const search = screen.getByRole("searchbox", { name: "Search chats" });
  const threadRect = () => threads.element().getBoundingClientRect();
  const chatRect = () =>
    screen.container.querySelector("[data-galaxy-chat-view]")!.getBoundingClientRect();
  const titles = () =>
    Array.from(screen.container.querySelectorAll("[data-galaxy-open-thread]"), (row) =>
      row.getAttribute("aria-label"),
    );

  await expect.element(button("All")).toHaveAttribute("aria-pressed", "true");
  expect(titles()).toEqual(["Harbor lights", "Harbor map", "Forest map"]);
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "created_at");
  expect(titles()).toEqual(["Forest map", "Harbor map", "Harbor lights"]);
  await button("Working").click();
  await button("Finished").click();
  expect(titles()).toEqual(["Harbor map", "Harbor lights"]);
  await userEvent.fill(search, "lights");
  await button("Harbor lights").click();
  await userEvent.fill(draft, "Unsent reply");
  expect(threadRect().right).toBeCloseTo(chatRect().left);
  expect(threadRect().top).toBeCloseTo(chatRect().top);

  await page.viewport(900, 1600);
  expect(threadRect().bottom).toBeCloseTo(chatRect().top);
  expect(threadRect().left).toBeCloseTo(chatRect().left);
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(threads).not.toBeInTheDocument();
  await expect.element(draft).toHaveValue("Unsent reply");
  await toggle.click();
  await expect.element(search).toHaveValue("lights");
  await expect.element(button("Finished")).toHaveAttribute("aria-pressed", "true");
  await button("New chat").click();
  await expect.element(draft).toHaveValue("");
  await userEvent.fill(draft, "New idea");
  await button("Harbor lights").click();
  await expect.element(draft).toHaveValue("Unsent reply");
  await userEvent.fill(search, "");
  await button("All").click();
  await button("Forest map").click();
  await expect.element(draft).toHaveValue("");
  await button("New chat").click();
  await expect.element(draft).toHaveValue("New idea");
});

it("samples and cancels frames in the window displaying the FPS readout", async () => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  using _frame = { [Symbol.dispose]: () => frame.remove() };
  const owner = frame.contentWindow!;
  using requestFrame = vi.spyOn(owner, "requestAnimationFrame").mockReturnValue(123);
  using cancelFrame = vi.spyOn(owner, "cancelAnimationFrame").mockImplementation(() => {});
  await using screen = await render(
    <OwnerWindowContext value={owner}>
      <GalaxyFpsCounter />
    </OwnerWindowContext>,
  );

  expect(requestFrame).toHaveBeenCalledOnce();
  await screen.rerender(
    <OwnerWindowContext value={owner}>
      <GalaxyFpsCounter paused />
    </OwnerWindowContext>,
  );
  expect(cancelFrame).toHaveBeenCalledWith(123);
});
