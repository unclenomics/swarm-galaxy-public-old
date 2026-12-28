import { isOpenPrivateForm } from "@t3tools/client-runtime/secret-request";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, type M } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadDetails } from "../../state/threads";

/**
 * The private forms open in the thread as it is now. `shell` is its row in the thread list, which
 * knows of a form in a thread that was not opened on this phone.
 */
export function openPrivateFormIds(
  threadRef: ScopedThreadRef,
  shell?: Pick<EnvironmentThreadShell, "source">,
): ReadonlyArray<string> {
  const items =
    appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(threadRef))?.projection
      .turnItems ?? [];
  const open = items.filter(isOpenPrivateForm).map((item) => String(item.id));
  const asked = shell?.source.pendingRuntimeRequest;
  // The list marks sign-in links the same way; only the loaded thread can tell them apart.
  return asked?.userOnly === true && !items.some((item) => String(item.id) === String(asked.id))
    ? [...open, String(asked.id)]
    : open;
}

const title = (resolve: M) => resolve(msg("Send now and close the private form?"));
const sendLabel = (resolve: M) => resolve(msg("Send now and close the form"));
const keepLabel = (resolve: M) => resolve(msg("Keep the form"));
const detail = (resolve: M) =>
  resolve(
    msg(
      "The agent is waiting for you to fill it in. Sending now closes it and clears what you typed there. Keep it, and your message waits until the agent is done.",
    ),
  );

/**
 * A message that reaches the running turn closes the private form the agent waits on, along with
 * whatever is typed in it. `dismissed` means neither: nothing is sent and nothing closes.
 */
export function askBeforeClosingPrivateForm(resolve: M): Promise<"send" | "keep" | "dismissed"> {
  return new Promise((answer) => {
    Dialog.alert(
      title(resolve),
      detail(resolve),
      [
        { text: sendLabel(resolve), style: "destructive", onPress: () => answer("send") },
        { text: keepLabel(resolve), onPress: () => answer("keep") },
        { text: resolve(msg("Cancel")), style: "cancel", onPress: () => answer("dismissed") },
      ],
      { cancelable: true, onDismiss: () => answer("dismissed") },
    );
  });
}

/** For a message that already waits in the queue: keeping the form leaves it there. */
export async function mayClosePrivateForm(
  threadRef: ScopedThreadRef,
  resolve: M,
): Promise<boolean> {
  if (openPrivateFormIds(threadRef).length === 0) return true;
  return new Promise((answer) => {
    void Dialog.confirm({
      title: title(resolve),
      message: detail(resolve),
      confirmText: sendLabel(resolve),
      cancelText: keepLabel(resolve),
      destructive: true,
      onConfirm: () => answer(true),
      onCancel: () => answer(false),
    });
  });
}
