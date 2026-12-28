import { useAtomValue } from "@effect/atom-react";
import { percentOf, summarizeHostStorage } from "@t3tools/client-runtime/host-storage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { part, plural, T, useGT } from "gt-react";
import { PlusIcon, ScaleIcon } from "lucide-react";
import { use, useSyncExternalStore } from "react";

import type { AddProjectTarget } from "../../hooks/useAddProjectTargets";
import { isPageInView, subscribePageInView } from "../../lib/documentActivity";
import { formatBytes } from "../../lib/formatBytes";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { environmentHostPressureAtom } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import type { EnvironmentOption } from "../BranchToolbar.logic";
import { HiddenThreadContext } from "../chat/backgroundThread";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { NewChatChip, NewChatRow } from "./GalaxyNewChatRow";
import { deriveThreadStatusKind } from "./GalaxyThreadList";

const NO_SAMPLE_ATOM = Atom.make(AsyncResult.initial<HostResourcesSnapshot, never>()).pipe(
  Atom.withLabel("galaxy-new-chat:no-load"),
);

function useComputerLoad(environmentId: EnvironmentId) {
  const hidden = use(HiddenThreadContext);
  const view = useOwnerWindow();
  const inView = useSyncExternalStore(
    (listener) => subscribePageInView(listener, view),
    () => isPageInView(view),
  );
  const result = useAtomValue(
    !hidden && inView
      ? serverEnvironment.liveHostResources({ environmentId, input: {} })
      : NO_SAMPLE_ATOM,
  );
  const strained = useAtomValue(environmentHostPressureAtom, (pressures) => {
    const pressure = pressures.get(environmentId);
    return [pressure?.cpu, pressure?.memory, pressure?.disk].some(
      (level) => level === "severe" || level === "elevated",
    );
  });
  const working = useAtomValue(
    environmentThreadShells.visibleThreadShellsAtom,
    (threads) =>
      threads.filter(
        (thread) =>
          thread.environmentId === environmentId && deriveThreadStatusKind(thread) === "running",
      ).length,
  );
  return { sample: result._tag === "Success" ? result.value : null, strained, working };
}

/** One computer the chat can run on, and how busy that computer is now. */
function ComputerChip({
  computer,
  pressed,
  disabled,
  onClick,
}: {
  readonly computer: Pick<EnvironmentOption, "environmentId" | "label" | "machine">;
  readonly pressed: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const { sample, strained, working } = useComputerLoad(computer.environmentId);
  const cpu =
    sample === null || sample.cpuUtilization === null ? null : percentOf(sample.cpuUtilization);
  const memory =
    sample === null || sample.totalMemoryBytes <= 0
      ? null
      : percentOf(1 - sample.availableMemoryBytes / sample.totalMemoryBytes);
  const storage = sample === null ? null : summarizeHostStorage(sample);
  const busy = cpu === null && memory === null ? null : Math.max(cpu ?? 0, memory ?? 0);
  const chats =
    working === 0
      ? gt`No chats working`
      : gt`${plural(
          { count: working },
          {
            one: part`${{ count: working }} chat working`,
            other: part`${{ count: working }} chats working`,
          },
        )}`;
  const details = [
    chats,
    cpu === null ? null : gt`Processor ${{ percent: cpu }}%`,
    memory === null ? null : gt`Memory ${{ percent: memory }}%`,
    storage === null ? null : gt`${{ free: formatBytes(storage.primary.freeBytes) }} of disk free`,
  ].filter(Boolean);
  return (
    <SharedTooltipTrigger
      label={[computer.label, ...details].join(" · ")}
      render={
        <NewChatChip
          pressed={pressed}
          disabled={disabled}
          onClick={onClick}
          aria-label={[computer.label, ...details].join(", ")}
          data-new-chat-computer={computer.environmentId}
        />
      }
    >
      <EnvironmentMachineIcon kind={computer.machine} className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{computer.label}</span>
      <span
        className={cn(
          "shrink-0 tabular-nums opacity-70",
          strained && "text-warning-foreground opacity-100",
        )}
      >
        {working === 0 ? null : (
          <span className="hidden @lg/new-chat:inline">
            {gt`${{ count: working }} working`}
            {busy === null ? null : " · "}
          </span>
        )}
        {busy === null ? null : gt`${{ percent: busy }}% busy`}
      </span>
    </SharedTooltipTrigger>
  );
}

/** Which computer the chat runs on. Computers without the project offer to get it. */
export function NewChatComputers({
  computers,
  environmentId,
  autoLabel,
  onAuto,
  locked,
  onChange,
  addTargets,
  onAdd,
}: {
  readonly computers: ReadonlyArray<EnvironmentOption>;
  readonly environmentId: EnvironmentId;
  /** Set while T3 picks the least busy computer. */
  readonly autoLabel: string | undefined;
  readonly onAuto: (() => void) | undefined;
  readonly locked: boolean;
  readonly onChange: ((environmentId: EnvironmentId) => void) | undefined;
  readonly addTargets: ReadonlyArray<AddProjectTarget>;
  readonly onAdd: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const auto = autoLabel !== undefined;
  return (
    <NewChatRow name="computer" label={<T>Computer</T>}>
      {computers.map((computer) => (
        <ComputerChip
          key={computer.environmentId}
          computer={computer}
          pressed={!auto && computer.environmentId === environmentId}
          disabled={locked || (onChange === undefined && computer.environmentId !== environmentId)}
          onClick={() => onChange?.(computer.environmentId)}
        />
      ))}
      {onAuto === undefined ? null : (
        <NewChatChip pressed={auto} disabled={locked} onClick={onAuto}>
          <ScaleIcon aria-hidden className="size-3" />
          <span className="min-w-0 truncate">
            <T>Choose for me</T>
          </span>
        </NewChatChip>
      )}
      {addTargets.map((target) => (
        <SharedTooltipTrigger
          key={target.environmentId}
          label={gt`${{ computer: target.label }} does not have this project yet. Add it there.`}
          render={
            <NewChatChip
              disabled={locked}
              onClick={() => onAdd(target.environmentId)}
              aria-label={gt`Add this project to ${{ computer: target.label }}`}
            />
          }
        >
          <PlusIcon aria-hidden className="size-3" />
          <span className="min-w-0 truncate">{target.label}</span>
        </SharedTooltipTrigger>
      ))}
    </NewChatRow>
  );
}
