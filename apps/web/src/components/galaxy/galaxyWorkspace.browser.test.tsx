import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { GalaxyChatDock } from "./GalaxyChatDock";
import { GalaxyFpsCounter } from "./GalaxyFpsCounter";

it("keeps the detached conversation and draft available alongside chats in both orientations", async () => {
  const container = document.createElement("div");
  container.className = "h-dvh";
  const noop = () => {};
  await page.viewport(1600, 900);
  await using screen = await render(
    <GalaxyChatDock
      overlay={false}
      draftId={1}
      onNewChat={noop}
      onLeaveDraft={noop}
      onClose={noop}
      onDockWindow={noop}
    />,
    { container },
  );
  const threads = screen.getByRole("region", { name: "Chats" });
  const toggle = screen.getByRole("button", { name: "Chats", exact: true });
  const draft = screen.getByRole("textbox", { name: "Chat message" });
  const threadRect = () => threads.element().getBoundingClientRect();
  const chatRect = () =>
    screen.container.querySelector("[data-galaxy-chat-view]")!.getBoundingClientRect();

  await expect.element(screen.getByRole("searchbox", { name: "Search chats" })).toBeVisible();
  await userEvent.fill(draft, "Unsent draft");
  expect(threadRect().right).toBeCloseTo(chatRect().left);
  expect(threadRect().top).toBeCloseTo(chatRect().top);

  await page.viewport(900, 1600);
  expect(threadRect().bottom).toBeCloseTo(chatRect().top);
  expect(threadRect().left).toBeCloseTo(chatRect().left);
  await userEvent.click(toggle);
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(threads).not.toBeInTheDocument();
  await expect.element(draft).toHaveValue("Unsent draft");
  await userEvent.click(toggle);
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(threads).toBeVisible();
  await expect.element(draft).toHaveValue("Unsent draft");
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
