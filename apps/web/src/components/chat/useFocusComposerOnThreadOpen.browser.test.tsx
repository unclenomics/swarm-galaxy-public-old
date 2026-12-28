import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { useFocusComposerOnThreadOpen } from "./useFocusComposerOnThreadOpen";

function ThreadProbe(props: { threadId: string; enabled?: boolean }) {
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  useFocusComposerOnThreadOpen(
    scopeThreadRef(EnvironmentId.make("rename"), ThreadId.make(props.threadId)),
    root,
    props.enabled ?? true,
    false,
    () => composerRef.current?.focus(),
  );
  return (
    <div ref={setRoot}>
      <div data-sidebar-row="thread:beta">
        <input aria-label="Thread title" />
      </div>
      <input aria-label="Search files" />
      <textarea aria-label="Message" ref={composerRef} />
    </div>
  );
}

// regression: #27195 double-clicking another thread's row lost its rename field to the composer
it("keeps the sidebar rename input when a double-click opens another thread", async () => {
  // Focus lands immediately on mount and must not steal a rename input on the next frame either.
  using _frames = fakeTimers();
  await using screen = await render(<ThreadProbe threadId="alpha" />, {
    // A bare hook probe; nothing here navigates.
    router: false,
  });
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }).element());

  const renameInput = screen.getByRole("textbox", { name: "Thread title" });
  renameInput.element().focus();
  await screen.rerender(<ThreadProbe threadId="beta" />);
  await act(() => vi.advanceTimersToNextFrame());
  await expect.element(renameInput).toHaveFocus();
});

it("leaves a field alone when its own chat comes into use, not when another chat opens", async () => {
  await using screen = await render(<ThreadProbe threadId="alpha" enabled={false} />, {
    router: false,
  });
  const search = screen.getByRole("textbox", { name: "Search files" });
  search.element().focus();
  await screen.rerender(<ThreadProbe threadId="alpha" />);
  await expect.element(search).toHaveFocus();

  // The files of one folder stay on screen when another chat of that folder opens.
  await screen.rerender(<ThreadProbe threadId="beta" />);
  await expect.element(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
});

it.each(["Key in the waiting list", "Password of a file"])(
  "never takes the caret from a private field: %s",
  async (name) => {
    const page = (threadId: string, enabled: boolean) => (
      <>
        <div data-v2-item-type="secret_request">
          <input aria-label="Key in the waiting list" />
        </div>
        <input aria-label="Password of a file" type="password" />
        <ThreadProbe threadId={threadId} enabled={enabled} />
      </>
    );
    await using screen = await render(page("alpha", false), { router: false });
    const field = screen.getByLabelText(name);
    field.element().focus();
    await screen.rerender(page("alpha", true));
    await expect.element(field).toHaveFocus();
    await screen.rerender(page("beta", true));
    await expect.element(field).toHaveFocus();
  },
);
