import { hasOpenPrivateForm } from "@t3tools/client-runtime/secret-request";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-react";

import { requestConfirmDialog } from "../../confirmDialog";
import type { MessageResolver } from "../../i18n/messages";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";

/** Reads the thread as it is now, for a send that started before the form opened. */
export function privateFormIsOpen(threadRef: ScopedThreadRef): boolean {
  return hasOpenPrivateForm(
    appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(threadRef))?.projection ?? null,
  );
}

let asking = false;

/**
 * A message that reaches the running turn closes the private form the agent waits on, along with
 * whatever is typed in it. `dismissed` means neither: nothing is sent and nothing closes.
 * So does a second press while the question is still open.
 */
export async function askBeforeClosingPrivateForm(
  resolve: MessageResolver,
): Promise<"send" | "keep" | "dismissed"> {
  if (asking) return "dismissed";
  asking = true;
  let dismissed = false;
  try {
    const send = await requestConfirmDialog(
      [
        resolve(msg("Send now and close the private form?")),
        resolve(
          msg(
            "The agent is waiting for you to fill it in. Sending now closes it and clears what you typed there. Keep it, and your message waits until the agent is done.",
          ),
        ),
      ].join("\n"),
      {
        labels: {
          confirm: resolve(msg("Send now and close the form")),
          cancel: resolve(msg("Keep the form")),
        },
        onDismiss: () => {
          dismissed = true;
        },
      },
    );
    if (send === true) return "send";
    return dismissed ? "dismissed" : "keep";
  } finally {
    asking = false;
  }
}

/** For a message that already waits in the queue: keeping the form leaves it there. */
export async function mayClosePrivateForm(
  threadRef: ScopedThreadRef,
  resolve: MessageResolver,
): Promise<boolean> {
  return !privateFormIsOpen(threadRef) || (await askBeforeClosingPrivateForm(resolve)) === "send";
}
