import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { pickTriageEnvironment } from "@t3tools/client-runtime/state/triage-target";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { IssueListEntry } from "@t3tools/contracts/issue";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { T, useGT, useMessages } from "gt-react";
import { BugIcon, CircleDotIcon, TicketIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { DraftId } from "../../composerDraftStore";
import { useStartTriage } from "../../hooks/useStartTriage";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { issueEnvironment, useIssueList } from "../../state/issues";
import { useDebouncedValue } from "../../state/queries";
import { serverEnvironment } from "../../state/server";
import { textDirection } from "../../textDirection";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { writeHandoffToComposer } from "../pullRequest/usePullRequestActions";
import { Command, CommandInput, CommandItem, CommandList } from "../ui/command";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { PickerRowContent } from "../ui/picker-row-content";
import { toastManager } from "../ui/toast";
import { NewChatChip, NewChatRow } from "./GalaxyNewChatRow";
import { environmentSupportsGalaxyBoard } from "./galaxyShell";
import {
  type GalaxyTicketEntry,
  type GalaxyTicketReader,
  searchTickets,
  ticketMessage,
  useTicketReader,
} from "./galaxyTicketReader";
import { useGalaxyViewState } from "./galaxyViewState";

const SHOWN_ROWS = 60;
const ISSUE_READ_TIMEOUT = "10 seconds";

interface PickerRow {
  readonly key: string;
  readonly code: string;
  readonly title: string;
}

function StartPicker({
  placeholder,
  query,
  onQueryChange,
  notice,
  icon,
  rows,
  picked,
  onPick,
}: {
  readonly placeholder: string;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  /** Said in place of the rows while there are none. */
  readonly notice: string;
  readonly icon: ReactNode;
  readonly rows: ReadonlyArray<PickerRow>;
  /** The row being read. */
  readonly picked: string | null;
  readonly onPick: (key: string) => void;
}) {
  return (
    <Command mode="none" value={query} onValueChange={onQueryChange} aria-label={placeholder}>
      <CommandInput placeholder={placeholder} />
      <CommandList className="max-h-80 overflow-y-auto">
        {rows.length === 0 ? (
          <div role="status" className="px-3 py-6 text-center text-muted-foreground text-sm">
            {notice}
          </div>
        ) : (
          rows.map((row) => (
            <CommandItem
              key={row.key}
              value={row.key}
              disabled={picked !== null}
              onClick={() => onPick(row.key)}
            >
              <PickerRowContent
                icon={icon}
                title={
                  <span className="truncate" dir={textDirection(row.title)}>
                    {row.title}
                  </span>
                }
                description={
                  <span className="truncate text-muted-foreground text-xs">{row.code}</span>
                }
              />
            </CommandItem>
          ))
        )}
      </CommandList>
    </Command>
  );
}

function useReadFailure() {
  const m = useMessages();
  return (title: string, error: unknown) =>
    toastManager.add({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? undefined,
    });
}

/** The issue with its text, or its title and address where the text cannot be read in time. */
async function readIssueMessage(environmentId: EnvironmentId, issue: IssueListEntry) {
  const { projectId, tracker, host, scope, key } = issue;
  const body = await Effect.runPromise(
    AtomRegistry.getResult(
      appAtomRegistry,
      issueEnvironment.detail({ environmentId, input: { projectId, tracker, host, scope, key } }),
      { suspendOnWaiting: true },
    ).pipe(
      Effect.map((detail) => detail.body.trim()),
      Effect.timeout(ISSUE_READ_TIMEOUT),
      Effect.orElseSucceed(() => ""),
    ),
  );
  return [`${issue.displayKey}: ${issue.title}\n${issue.url}`, body].filter(Boolean).join("\n\n");
}

function IssuePicker({
  environmentId,
  projectId,
  onText,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly onText: (text: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const asked = useDebouncedValue(query.trim(), 250);
  const { answers, isPending, error } = useIssueList([
    {
      environmentId,
      input: {
        state: "open",
        projectId,
        limit: SHOWN_ROWS,
        ...(asked === "" ? {} : { query: asked.slice(0, 200) }),
      },
    },
  ]);
  const issues = answers.flatMap(([, answer]) => answer.entries);
  const keyOf = (issue: IssueListEntry) => JSON.stringify([issue.host, issue.scope, issue.key]);
  return (
    <StartPicker
      placeholder={gt`Search open issues`}
      query={query}
      onQueryChange={setQuery}
      notice={
        isPending || asked !== query.trim() ? gt`Loading…` : (error ?? gt`No open issues found.`)
      }
      icon={<CircleDotIcon aria-hidden className="size-4 shrink-0" />}
      rows={issues.map((issue) => ({
        key: keyOf(issue),
        code: issue.displayKey,
        title: issue.title,
      }))}
      picked={picked}
      onPick={(key) => {
        const issue = issues.find((each) => keyOf(each) === key);
        if (!issue) return;
        setPicked(key);
        void readIssueMessage(environmentId, issue).then(onText);
      }}
    />
  );
}

function TicketPicker({
  environmentId,
  onText,
}: {
  readonly environmentId: EnvironmentId;
  readonly onText: (text: string) => void;
}) {
  const gt = useGT();
  const readFailed = useReadFailure();
  const { reader, failed: unreachable } = useTicketReader(environmentId);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [tickets, setTickets] = useState<ReadonlyArray<GalaxyTicketEntry> | null>(null);
  const [failed, setFailed] = useState(false);
  const [listed, setListed] = useState<GalaxyTicketReader | null>(null);
  if (reader !== null && listed !== reader) {
    setListed(reader);
    void reader.list().then(setTickets, () => setFailed(true));
  }
  return (
    <StartPicker
      placeholder={gt`Search tickets by number or name`}
      query={query}
      onQueryChange={setQuery}
      notice={
        failed || unreachable
          ? gt`Could not reach the board.`
          : tickets === null
            ? gt`Loading…`
            : gt`No tickets found.`
      }
      icon={<TicketIcon aria-hidden className="size-4 shrink-0" />}
      rows={searchTickets(tickets ?? [], query, SHOWN_ROWS).map((ticket) => ({
        key: ticket.id,
        code: ticket.id,
        title: ticket.name,
      }))}
      picked={picked}
      onPick={(id) => {
        if (reader === null) return;
        setPicked(id);
        void reader.read(id).then(
          (ticket) => onText(ticketMessage(ticket, gt`Done when:`)),
          (error: unknown) => {
            setPicked(null);
            readFailed(gt`Could not read the ticket`, error);
          },
        );
      }}
    />
  );
}

/** Puts a pull request, an issue, a ticket or a problem report into the first message. */
export function NewChatStart({
  draftId,
  environmentId,
  projectId,
  onPullRequest,
  onAdded,
}: {
  readonly draftId: DraftId;
  readonly environmentId: EnvironmentId;
  /** Null for a chat without a project, which has no issues to start from. */
  readonly projectId: ProjectId | null;
  readonly onPullRequest: (() => void) | undefined;
  readonly onAdded: () => void;
}) {
  const gt = useGT();
  const [picking, setPicking] = useState<"issue" | "ticket" | null>(null);
  const [view] = useGalaxyViewState();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connected = useConnectedEnvironmentIds();
  const startTriage = useStartTriage();
  const capabilitiesOf = (id: EnvironmentId | null) =>
    environments.find((entry) => entry.environmentId === id)?.serverConfig?.environment
      .capabilities;

  const withBoard = environments.filter(
    (entry) => connected.includes(entry.environmentId) && environmentSupportsGalaxyBoard(entry),
  );
  const boardEnvironmentId =
    (
      withBoard.find((entry) => entry.environmentId === view.environmentId) ??
      withBoard.find((entry) => entry.environmentId === primaryEnvironmentId) ??
      withBoard[0]
    )?.environmentId ?? null;
  const triageEnvironmentId = pickTriageEnvironment({
    onScreen: environmentId,
    primary: primaryEnvironmentId,
    connected,
    supportsTriage: (id) => capabilitiesOf(id)?.triage === true,
  });
  const mayTriage = useAtomValue(
    serverEnvironment.prepareTriage.permissionAtom(triageEnvironmentId),
  );
  const offersIssues = projectId !== null && capabilitiesOf(environmentId)?.issues === true;
  const offersTriage = mayTriage && capabilitiesOf(triageEnvironmentId)?.triage === true;
  if (!onPullRequest && !offersIssues && boardEnvironmentId === null && !offersTriage) return null;

  const add = (text: string) => {
    writeHandoffToComposer(draftId, { prompt: text });
    setPicking(null);
    onAdded();
  };
  return (
    <NewChatRow name="start" label={<T>Start from</T>}>
      {onPullRequest ? (
        <NewChatChip onClick={onPullRequest}>
          <PullRequestGlyph.pullRequest aria-hidden className="size-3" />
          <T>Pull request</T>
        </NewChatChip>
      ) : null}
      {offersIssues ? (
        <NewChatChip onClick={() => setPicking("issue")}>
          <CircleDotIcon aria-hidden className="size-3" />
          <T context="an issue in an issue tracker">Issue</T>
        </NewChatChip>
      ) : null}
      {boardEnvironmentId === null ? null : (
        <NewChatChip onClick={() => setPicking("ticket")}>
          <TicketIcon aria-hidden className="size-3" />
          <T context="a ticket on the board">Ticket</T>
        </NewChatChip>
      )}
      {offersTriage && triageEnvironmentId !== null ? (
        <NewChatChip onClick={() => void startTriage(triageEnvironmentId, draftId).then(onAdded)}>
          <BugIcon aria-hidden className="size-3" />
          <T>Report a problem</T>
        </NewChatChip>
      ) : null}
      {picking === null ? null : (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPicking(null);
          }}
        >
          <DialogPopup className="max-w-xl" showCloseButton={false}>
            <DialogTitle className="sr-only">
              {picking === "issue" ? gt`Start from an issue` : gt`Start from a ticket`}
            </DialogTitle>
            {picking === "issue" && projectId !== null ? (
              <IssuePicker environmentId={environmentId} projectId={projectId} onText={add} />
            ) : null}
            {picking === "ticket" && boardEnvironmentId !== null ? (
              <TicketPicker environmentId={boardEnvironmentId} onText={add} />
            ) : null}
          </DialogPopup>
        </Dialog>
      )}
    </NewChatRow>
  );
}
