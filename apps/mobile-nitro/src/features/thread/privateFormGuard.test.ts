import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { mSource } from "gt-i18n";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const phone = vi.hoisted(() => ({
  titles: [] as string[][],
  choice: 0,
  secretStatus: "pending",
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the native alert exists only on a phone
vi.mock("app-t3uikit", () => ({
  T3UIKit: class {
    alert(_title: string, _message: string, actions: ReadonlyArray<{ readonly title: string }>) {
      phone.titles.push(actions.map((action) => action.title));
      return Promise.resolve(phone.choice);
    }
  },
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- loads native code
vi.mock("../../platform/native.ts", () => ({ copyText: () => {} }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- loads native code
vi.mock("nitro-ui-core", () => ({ Platform: { OS: "ios" } }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the app registry loads the native scheduler
vi.mock("../../state/registry.ts", async () => {
  const { AtomRegistry } = await import("effect/reactivity");
  return { appAtomRegistry: AtomRegistry.make() };
});
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the thread state connects to a server
vi.mock("../../state/threads.ts", () => ({
  environmentThreadDetails: {
    // The form's row is outside the loaded history; only the thread's own items still hold it.
    quietThreadAtom: () =>
      Atom.make({
        projection: {
          visibleTurnItems: [],
          turnItems: [{ type: "secret_request", secretStatus: phone.secretStatus }],
        },
      }),
  },
}));

import {
  askBeforeClosingPrivateForm,
  mayClosePrivateForm,
  privateFormIsOpen,
} from "./privateFormGuard.ts";

const ref = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};

describe("privateFormGuard", () => {
  beforeEach(() => {
    phone.titles = [];
    phone.choice = 0;
    phone.secretStatus = "pending";
  });

  it("maps each answer, and a dismissed alert, to what happens to the form", async () => {
    for (const [choice, outcome] of [
      [0, "send"],
      [1, "keep"],
      [2, "dismissed"],
      [-1, "dismissed"],
    ] as const) {
      phone.choice = choice;
      expect(await askBeforeClosingPrivateForm(mSource)).toBe(outcome);
    }
    expect(phone.titles[0]).toEqual(["Send now and close the form", "Keep the form", "Cancel"]);
  });

  it("asks before a queued message closes the form, and only while one is open", async () => {
    expect(privateFormIsOpen(ref)).toBe(true);
    expect(await mayClosePrivateForm(ref, mSource)).toBe(true);
    for (const choice of [1, -1]) {
      phone.choice = choice;
      expect(await mayClosePrivateForm(ref, mSource)).toBe(false);
    }
    expect(phone.titles).toHaveLength(3);

    phone.secretStatus = "saved";
    expect(await mayClosePrivateForm(ref, mSource)).toBe(true);
    expect(phone.titles).toHaveLength(3);
  });
});
