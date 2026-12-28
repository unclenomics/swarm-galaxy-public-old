import { hasOpenPrivateForm } from "@t3tools/client-runtime/secret-request";
import { msg } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadDetails, type ThreadRef } from "../../state/threads.ts";
import { showAlert } from "../../ui/uikit.ts";

/** Reads the thread as it is now, for a send that started before the form opened. */
export function privateFormIsOpen(ref: ThreadRef): boolean {
  return hasOpenPrivateForm(
    appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(ref))?.projection ?? null,
  );
}

const ask = (m: MessageResolver, actions: Parameters<typeof showAlert>[2]) =>
  showAlert(
    m(msg("Send now and close the private form?")),
    m(
      msg(
        "The agent is waiting for you to fill it in. Sending now closes it and clears what you typed there. Keep it, and your message waits until the agent is done.",
      ),
    ),
    [{ title: m(msg("Send now and close the form")), style: "destructive" }, ...(actions ?? [])],
  );

/**
 * A message that reaches the running turn closes the private form the agent waits on, along with
 * whatever is typed in it. `dismissed` means neither: nothing is sent and nothing closes.
 */
export async function askBeforeClosingPrivateForm(
  m: MessageResolver,
): Promise<"send" | "keep" | "dismissed"> {
  const choice = await ask(m, [
    { title: m(msg("Keep the form")) },
    { title: m(msg("Cancel")), style: "cancel" },
  ]);
  return choice === 0 ? "send" : choice === 1 ? "keep" : "dismissed";
}

/** For a message that already waits in the queue: keeping the form leaves it there. */
export async function mayClosePrivateForm(ref: ThreadRef, m: MessageResolver): Promise<boolean> {
  if (!privateFormIsOpen(ref)) return true;
  return (await ask(m, [{ title: m(msg("Keep the form")), style: "cancel" }])) === 0;
}
