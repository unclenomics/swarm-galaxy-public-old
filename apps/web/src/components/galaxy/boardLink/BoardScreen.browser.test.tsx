import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../../test/render";
import "../../../index.css";
import { BoardScreen } from "./BoardScreen";

it.each([
  [1920, 1080],
  [1366, 768],
  [1280, 800],
])("shows live tickets and keeps chat and settings at %ix%i", async (width, height) => {
  await page.viewport(width, height);
  const chat = vi.fn(),
    settings = vi.fn();
  const read = vi
    .fn()
    .mockResolvedValueOnce({
      tickets: [{ id: "QA-1", name: "Check lights", ticket_state: "open" }],
    })
    .mockResolvedValue({
      tickets: [{ id: "QA-1", name: "Check lights", ticket_state: "claimed" }],
    });
  const container = document.createElement("div");
  container.style.height = "100vh";
  await using screen = await render(
    <BoardScreen
      title="GRAVITY ENGINE"
      paused={false}
      read={read}
      onRetry={vi.fn()}
      onOpenSettings={settings}
      onSwitchToChat={chat}
      canSwitchToChat
      onTicketNames={vi.fn()}
    />,
    { container },
  );
  await expect.element(screen.getByText("Check lights")).toBeVisible();
  await expect.element(page.getByText("open", { exact: true })).toBeVisible();
  expect(document.querySelector("iframe")).toBeNull();
  await page.getByRole("button", { name: "Chat" }).click();
  await page.getByRole("button", { name: "Settings" }).click();
  expect(chat).toHaveBeenCalledOnce();
  expect(settings).toHaveBeenCalledOnce();
  await expect.element(page.getByText("claimed"), { timeout: 5000 }).toBeVisible();
  await page.getByRole("searchbox").fill("missing");
  await expect.element(page.getByText("No tickets found")).toBeVisible();
});
