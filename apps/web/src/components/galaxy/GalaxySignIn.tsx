import { useAtomValue } from "@effect/atom-react";
import { providerNames } from "@t3tools/client-runtime/provider-sign-in";
import { requestTimeLeft } from "@t3tools/client-runtime/secret-request";
import { useNavigate } from "@tanstack/react-router";
import { msg, part, plural, useGT, useLocale, useMessages } from "gt-react";
import { ArrowUpRightIcon, CopyIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useNowSecond } from "../../hooks/useNowSecond";
import { SignInStatus } from "../settings/ProviderAuthenticationSection";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  type ProviderSignInCard,
  providerSignInsAtom,
  putOffSignIn,
  useNeedsYouList,
} from "./needsYouState";
import {
  openSignInPage,
  pageHoldsCode,
  pasteSignIn,
  signIn,
  signInAll,
  type SignInRun,
  signInRunsAtom,
  stopSignIn,
  stopSignInAll,
} from "./providerSignIns";

const isRunning = (run: SignInRun | undefined) =>
  run !== undefined && run.step !== "failed" && run.step !== "done";

const Row = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-1.5">{children}</div>
);

function LinkTimeLeft({ expiresAt }: { readonly expiresAt: number }) {
  const gt = useGT();
  const secondsLeft = Math.max(0, Math.ceil((expiresAt - useNowSecond()) / 1_000));
  return (
    <p className="text-xs text-muted-foreground tabular-nums">
      {gt`This link works for another ${{ time: requestTimeLeft(secondsLeft) }}.`}
    </p>
  );
}

/** Sends what is pasted at once. The field never shows it, and is empty again after. */
function PasteAnswer({
  card,
  kind,
}: {
  readonly card: ProviderSignInCard;
  readonly kind: "code" | "url";
}) {
  const gt = useGT();
  const [typed, setTyped] = useState("");
  const [sending, setSending] = useState(false);
  const submit = async (text: string) => {
    if (sending || text.trim() === "") return;
    setTyped("");
    setSending(true);
    await pasteSignIn(card, text);
    setSending(false);
  };
  const label =
    kind === "code"
      ? gt`Paste the code from the page here`
      : gt`If the last page does not load, paste its address here`;
  return (
    <form
      className="grid gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(typed);
      }}
    >
      <Input
        size="sm"
        type="password"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        maxLength={16_384}
        disabled={sending}
        value={typed}
        onChange={(event) => setTyped(event.currentTarget.value)}
        onPaste={(event) => {
          event.preventDefault();
          void submit(event.clipboardData.getData("text"));
        }}
      />
      {typed === "" ? null : (
        <Button type="submit" size="sm" variant="outline" className="w-fit" disabled={sending}>
          {gt`Send`}
        </Button>
      )}
    </form>
  );
}

function ApprovePage({
  card,
  run,
}: {
  readonly card: ProviderSignInCard;
  readonly run: Extract<SignInRun, { readonly step: "approve" }>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { code, paste, opened } = run;
  const mustType = code !== null && !pageHoldsCode(run.url, code);
  const { copyToClipboard } = useCopyToClipboard({
    target: {
      target: "Sign-in code",
      unavailableMessage: msg("Clipboard API is unavailable while copying Sign-in code."),
      failureMessage: msg("Failed to copy Sign-in code to the clipboard."),
    },
  });
  const open = () => {
    if (mustType) copyToClipboard(code, undefined);
    void openSignInPage(card.key);
  };
  return (
    <>
      {code === null ? null : (
        <>
          <p>
            {mustType ? gt`Enter this code on the page:` : gt`Check that the page shows this code:`}
          </p>
          <p className="font-mono text-base tabular-nums select-all" dir="ltr">
            {code}
          </p>
        </>
      )}
      {opened ? (
        <SignInStatus busy>
          {paste?.kind === "code"
            ? gt`Approve it in your browser, then copy the code it shows.`
            : gt`Approve it in your browser. The rest happens by itself.`}
        </SignInStatus>
      ) : null}
      {paste === null ? null : <PasteAnswer card={card} kind={paste.kind} />}
      {run.error === null ? null : (
        <p role="alert" className="text-destructive-foreground" dir="auto">
          {m(run.error)}
        </p>
      )}
      <Row>
        <Button size="sm" variant={opened ? "outline" : "default"} onClick={open}>
          {mustType ? <CopyIcon aria-hidden /> : null}
          {opened
            ? gt`Open the page again`
            : mustType
              ? gt`Copy the code and open the page`
              : gt`Open the sign-in page`}
          {mustType ? null : <ArrowUpRightIcon aria-hidden />}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => stopSignIn(card.key)}>
          {gt`Cancel`}
        </Button>
      </Row>
      {run.expiresAt === null ? null : <LinkTimeLeft expiresAt={run.expiresAt} />}
    </>
  );
}

/** One provider on one computer: from the button to signed in, without leaving the list. */
export function ProviderSignInAsk({ entry: card }: { readonly entry: ProviderSignInCard }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const navigate = useNavigate();
  const run = useAtomValue(signInRunsAtom).get(card.key);
  const computer = card.environmentLabel;
  const { endsAt } = card;
  const day =
    endsAt === null
      ? ""
      : new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(endsAt);
  const works = card.reason !== "signed-out";
  const start = works ? gt`Sign in again` : gt`Sign in`;
  return (
    <>
      <p dir="auto">
        {card.reason === "signed-out"
          ? gt`${{ computer }} is signed out.`
          : card.reason === "ends-soon"
            ? gt`The sign-in on ${{ computer }} ends on ${{ day }}. Workers there stop then.`
            : gt`${{ computer }} is signed in.`}
      </p>
      {run === undefined || run.step === "failed" ? (
        <>
          {run === undefined ? null : (
            <p role="alert" className="text-destructive-foreground" dir="auto">
              {m(run.error)}
            </p>
          )}
          <Row>
            <Button
              size="sm"
              variant={card.reason === "asked" ? "outline" : "default"}
              onClick={() => void signIn(card)}
            >
              {run === undefined ? start : gt`Try again`}
            </Button>
            {run === undefined ? null : (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void navigate({
                    to: "/settings/providers",
                    search: { environmentId: card.environmentId, instanceId: card.instanceId },
                  })
                }
              >
                {gt`Open its settings`}
              </Button>
            )}
            {card.reason === "asked" ? null : (
              <Button size="sm" variant="ghost" onClick={() => putOffSignIn(card.key)}>
                {gt`Not today`}
              </Button>
            )}
          </Row>
        </>
      ) : run.step === "approve" ? (
        <ApprovePage card={card} run={run} />
      ) : (
        <Row>
          <SignInStatus busy={run.step !== "queued" && run.step !== "done"}>
            {run.step === "queued"
              ? gt`Waits for its turn.`
              : run.step === "starting"
                ? gt`Getting a fresh link…`
                : run.step === "checking"
                  ? gt`Checking the sign-in…`
                  : gt`Signed in.`}
          </SignInStatus>
          {run.step === "queued" || run.step === "starting" ? (
            <Button size="sm" variant="ghost" onClick={() => stopSignIn(card.key)}>
              {run.step === "queued" ? gt`Skip` : gt`Cancel`}
            </Button>
          ) : null}
        </Row>
      )}
    </>
  );
}

/** Above the cards: all sign-ins in one go, one page after another. */
export function SignInAllRow() {
  const gt = useGT();
  const cards = useAtomValue(providerSignInsAtom);
  const runs = useAtomValue(signInRunsAtom);
  const asked = useNeedsYouList((state) => state.asked);
  if (asked !== null && !cards.some((card) => card.driver === asked)) {
    return (
      <p className="border-b border-(--line-default) px-3 py-2 text-sm text-muted-foreground">
        {gt`No connected computer can sign in to ${{ provider: providerNames({ driver: asked }).name }}.`}
      </p>
    );
  }
  const waiting = cards.filter((card) => card.reason !== "asked");
  const queued = waiting.filter((card) => runs.get(card.key)?.step === "queued").length;
  const ready = waiting.filter((card) => !isRunning(runs.get(card.key)));
  if (queued === 0 && ready.length < 2) return null;
  return (
    <div className="flex items-center gap-2 border-b border-(--line-default) px-3 py-2 text-sm">
      <span className="min-w-0 flex-1">
        {queued > 0
          ? gt`${plural(
              { count: queued },
              {
                one: part`${{ count: queued }} more sign-in after this one`,
                other: part`${{ count: queued }} more sign-ins after this one`,
              },
            )}`
          : gt`${plural(
              { count: ready.length },
              {
                one: part`${{ count: ready.length }} sign-in waits`,
                other: part`${{ count: ready.length }} sign-ins wait`,
              },
            )}`}
      </span>
      {queued > 0 ? (
        <Button size="sm" variant="outline" onClick={stopSignInAll}>
          {gt`Stop`}
        </Button>
      ) : (
        <Button size="sm" onClick={() => void signInAll(ready)}>
          {gt`Sign in all`}
        </Button>
      )}
    </div>
  );
}
