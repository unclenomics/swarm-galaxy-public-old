import { T, useGT } from "gt-react";
import { FolderGit2Icon, FolderGitIcon, FolderIcon, HistoryIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { EnvMode } from "../BranchToolbar.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { NewChatChip, NewChatRow } from "./GalaxyNewChatRow";

/** Whether the chat works in its own copy of the code or in the project's folder, and from where. */
export function NewChatCode({
  offersCopies,
  forced,
  locked,
  mode,
  copyPath,
  onModeChange,
  previousCopy,
  onUsePreviousCopy,
  children,
}: {
  /** False when the folder has no repository a copy could come from. */
  readonly offersCopies: boolean;
  /** One message to several models needs a copy for each. */
  readonly forced: boolean;
  readonly locked: boolean;
  readonly mode: EnvMode;
  /** The copy already chosen, such as a pull request's checkout. */
  readonly copyPath: string | null;
  readonly onModeChange: (mode: EnvMode) => void;
  readonly previousCopy: string | null;
  readonly onUsePreviousCopy: () => void;
  /** The branch and the repositories, in T3's own pickers. */
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const ownCopy = forced || (mode === "worktree" && copyPath === null);
  if (!offersCopies) {
    return (
      <NewChatRow name="code" label={<T>Code</T>}>
        <span className="flex h-7 items-center gap-1.5 text-muted-foreground sm:h-6">
          <FolderIcon aria-hidden className="size-3 shrink-0" />
          <T>Works directly in its folder</T>
        </span>
      </NewChatRow>
    );
  }
  return (
    <NewChatRow name="code" label={<T>Code</T>}>
      <SharedTooltipTrigger
        label={gt`A separate copy of the code, so other chats are not disturbed`}
        render={
          <NewChatChip
            pressed={ownCopy}
            disabled={locked}
            onClick={() => {
              if (!ownCopy) onModeChange("worktree");
            }}
          />
        }
      >
        <FolderGit2Icon aria-hidden className="size-3" />
        <T>Its own copy</T>
      </SharedTooltipTrigger>
      {forced ? null : (
        <SharedTooltipTrigger
          label={copyPath ?? gt`The project's own folder, shared with every chat that uses it`}
          render={
            <NewChatChip
              pressed={!ownCopy}
              disabled={locked}
              onClick={() => {
                if (ownCopy) onModeChange("local");
              }}
            />
          }
        >
          {copyPath === null ? (
            <>
              <FolderIcon aria-hidden className="size-3" />
              <T>Shared folder</T>
            </>
          ) : (
            <>
              <FolderGitIcon aria-hidden className="size-3" />
              <T>Existing copy</T>
            </>
          )}
        </SharedTooltipTrigger>
      )}
      {previousCopy === null ? null : (
        <SharedTooltipTrigger
          label={previousCopy}
          render={<NewChatChip pressed={false} disabled={locked} onClick={onUsePreviousCopy} />}
        >
          <HistoryIcon aria-hidden className="size-3" />
          <T>Last copy again</T>
        </SharedTooltipTrigger>
      )}
      {children}
    </NewChatRow>
  );
}
