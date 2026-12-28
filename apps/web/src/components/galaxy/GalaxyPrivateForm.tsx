import {
  secretRequestAnswerInput,
  secretRequestInputs,
  secretRequestPrivacyNote,
  secretRequestReasonParts,
  type SecretRequestItem,
} from "@t3tools/client-runtime/secret-request";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretProviderId } from "@t3tools/contracts/secretReference";
import { useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, LockKeyholeIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSecretRequestSources } from "../chat/SecretRequestCard";
import { SecretSourceSelect } from "../settings/SecretSourceInput";
import { Button } from "../ui/button";

// Keep typed values only on their own controls. In particular, do not register a
// thread-wide paste target: two different requests may be waiting in this chat.
export function GalaxyPrivateForm({
  environmentId,
  item,
}: {
  environmentId: EnvironmentId;
  item: SecretRequestItem;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const locked = useRef(false);
  const [phase, setPhase] = useState<"ready" | "sending" | "sent" | "failed">("ready");
  const [valid, setValid] = useState(false);
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(null);
  const providers = useSecretRequestSources(environmentId);
  const sources = item.fields ? [] : providers;
  const source = sources.find((s) => s.id === sourceId);
  const answer = useAtomCommand(serverEnvironment.answerSecretRequest, {
    label: "answer secret request",
    reportFailure: false,
    reportDefect: false,
  });
  const fields = secretRequestInputs(item, m);
  const reason = secretRequestReasonParts(item);
  const setup = reason.link ? new URL(reason.link.href) : null;
  const busy = phase === "sending" || phase === "sent";
  const reset = () => {
    form.current?.reset();
    setValid(false);
  };
  const read = () => {
    const controls = form.current?.querySelectorAll<HTMLInputElement>("[data-private-field]");
    if (!controls || fields.length !== controls.length) return null;
    if (sourceId !== null) {
      if (!source || !controls[0]) return null;
      return secretRequestAnswerInput(item, {
        type: "reference",
        source,
        reference: controls[0].value,
      });
    }
    const values = Object.fromEntries(fields.map((f, i) => [f.key, controls[i]?.value ?? ""]));
    return secretRequestAnswerInput(item, { type: "save", values });
  };
  async function send(decline: boolean) {
    if (locked.current) return;
    const input = decline ? secretRequestAnswerInput(item, { type: "decline" }) : read();
    if (!input) return;
    locked.current = true;
    reset();
    setPhase("sending");
    try {
      if ((await answer({ environmentId, input }))._tag === "Success") {
        setPhase("sent"); // Keep locked until the server replaces the waiting item.
        return;
      }
    } catch {
      // A rejected transport may include submitted values. Do not display or log it.
    }
    locked.current = false;
    setPhase("failed");
  }
  return (
    <form
      ref={form}
      data-v2-item-type="secret_request"
      aria-labelledby={id}
      className="grid min-w-0 gap-1.5 rounded-md border border-(--line-strong) bg-(--bg-surface) p-2"
      autoComplete="off"
      onPaste={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onSubmit={(e) => {
        e.preventDefault();
        void send(false);
      }}
    >
      <h3 id={id} className="flex items-center gap-1.5 font-semibold text-(--accent-75)">
        <LockKeyholeIcon aria-hidden className="size-4 shrink-0" />
        <bdi>{item.label}</bdi>
      </h3>
      <p dir="auto" className="whitespace-pre-line">
        {reason.before}
        {reason.link && setup && !setup.username && !setup.password && (
          <a
            href={reason.link.href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-(--accent-65) underline underline-offset-2"
          >
            {reason.link.host}
            <ArrowUpRightIcon aria-hidden className="inline size-3.5" />
          </a>
        )}
        {reason.after}
      </p>
      <p id={id + "-privacy"} className="text-(--ink-secondary)">
        {secretRequestPrivacyNote(item, m)}
      </p>
      {sources.length > 0 && (
        <SecretSourceSelect
          value={sourceId}
          sources={sources}
          label={item.label}
          disabled={busy}
          onValueChange={(next) => {
            reset();
            setSourceId(next);
          }}
        />
      )}
      {fields.map((field, index) => (
        <label className="grid min-w-0 gap-1 font-medium" key={field.key}>
          <span className={item.fields ? undefined : "sr-only"} dir={field.labelDirection}>
            {field.label}
          </span>
          <input
            key={JSON.stringify([index, sourceId])}
            data-private-field=""
            type={field.secret ? "password" : "text"}
            required={!field.optional}
            placeholder={source?.referencePlaceholder ?? field.placeholder}
            aria-describedby={id + "-privacy"}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            className="min-w-0 w-full rounded-xs border border-(--line-strong) bg-(--bg-well) px-2 py-1.5 font-normal focus-visible:outline-2 focus-visible:outline-(--accent-65) [&::-ms-reveal]:hidden"
            disabled={busy}
            onInput={() => setValid(read() !== null)}
          />
        </label>
      ))}
      {source && !valid && (
        <p className="text-(--ink-secondary)">{source.invalidReferenceMessage}</p>
      )}
      {phase === "failed" && (
        <p role="alert" className="text-(--alarm-65)">
          {gt`Reply unconfirmed. Check this request, then re-enter the values or decline to retry.`}
        </p>
      )}
      {busy && (
        <p role="status">{phase === "sent" ? gt`Sent. Waiting for confirmation…` : gt`Sending…`}</p>
      )}
      <div className="mt-0.5 flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void send(true)}
        >{gt`Decline`}</Button>
        <Button type="submit" size="sm" disabled={busy || !valid}>{gt`Save securely`}</Button>
      </div>
    </form>
  );
}
