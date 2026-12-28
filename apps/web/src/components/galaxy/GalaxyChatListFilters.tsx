import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { SearchIcon, XIcon } from "lucide-react";
import { type RefObject, useRef } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import {
  getSidebarProjectSettingsKey,
  projectGroupsSpanEnvironments,
} from "../../sidebarProjectGrouping";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { SidebarProjectScopeMenu } from "../sidebar/SidebarProjectScopeMenu";
import { CHAT_LIST_OWNERS, type ChatListOwner } from "./GalaxyChatList.logic";
import type { ChatListScope } from "./GalaxyChatListData";
import { chatSearchResultId, type ChatSearchKeys } from "./GalaxyChatListSearch";

/** Search, the project and computer filter, and whose chats to list. */
export function GalaxyChatListFilters({
  searchRef,
  resultsId,
  query,
  keys,
  scope,
  owner,
  onOwnerChange,
}: {
  readonly searchRef: RefObject<HTMLInputElement | null>;
  readonly resultsId: string;
  readonly query: string;
  readonly keys: ChatSearchKeys;
  readonly scope: ChatListScope;
  readonly owner: ChatListOwner;
  readonly onOwnerChange: (owner: ChatListOwner) => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const scopeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const showsResults = query.trim().length > 0 || keys.showRecent;
  const owners = {
    all: gt({ context: "filter: every chat" })`All`,
    yours: gt({ context: "filter: chats the user started" })`Yours`,
    workers: gt({ context: "filter: chats of agents that work on tickets" })`Workers`,
  };
  const picked = [
    ...scope.scopedProjectGroups.map((group) => group.displayName),
    ...(scope.excludedEnvironmentIds.size === 0
      ? []
      : scope.environments
          .filter((environment) => !scope.excludedEnvironmentIds.has(environment.environmentId))
          .map((environment) => environment.label)),
  ];
  return (
    <div className="flex shrink-0 flex-col gap-1.5 p-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <div className="relative flex min-w-0 flex-1 items-center">
          <SearchIcon
            className="pointer-events-none absolute start-2.5 size-3.5 text-(--ink-secondary)"
            aria-hidden
          />
          <input
            ref={searchRef}
            type="text"
            role="combobox"
            data-galaxy-thread-search=""
            autoComplete="off"
            spellCheck={false}
            dir="auto"
            value={query}
            placeholder={gt`Search titles and messages`}
            aria-label={gt`Search chats`}
            aria-autocomplete="list"
            aria-expanded={showsResults}
            aria-controls={showsResults ? resultsId : undefined}
            aria-activedescendant={
              showsResults && keys.activeIndex >= 0
                ? chatSearchResultId(resultsId, keys.activeIndex)
                : undefined
            }
            className="h-7.5 w-full min-w-0 rounded-xs border border-(--line-strong) bg-(--bg-well) ps-8 pe-7 text-sm text-(--ink-primary) placeholder:text-(--ink-muted) focus-visible:border-(--accent-65) focus-visible:outline-none"
            onChange={(event) => keys.change(event.currentTarget.value)}
            {...keys.fieldProps}
          />
          {query.length > 0 ? (
            <button
              type="button"
              aria-label={gt`Clear search`}
              className="absolute end-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-xs text-(--ink-secondary) hover:text-(--ink-primary)"
              onClick={() => {
                keys.change("");
                searchRef.current?.focus();
              }}
            >
              <XIcon className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </div>
        {scope.projects.length > 0 || scope.excludedEnvironmentIds.size > 0 ? (
          <div
            data-galaxy-chat-scope=""
            className="flex shrink-0 rounded-xs border border-(--line-strong) bg-(--bg-well)"
          >
            <SidebarProjectScopeMenu
              triggerRef={scopeTriggerRef}
              environments={scope.environments}
              excludedEnvironmentIds={scope.excludedEnvironmentIds}
              onChangeEnvironmentFilter={scope.changeEnvironmentFilter}
              scopeGroups={scope.scopeGroups}
              scopedProjectGroups={scope.scopedProjectGroups}
              projectScopeKeys={scope.projectScopeKeys}
              showProjectEnvironments={projectGroupsSpanEnvironments(scope.projectGroups)}
              primaryEnvironmentId={primaryEnvironmentId}
              environmentMachineById={scope.lookups.environmentMachineById}
              keybindings={keybindings}
              onSetProjectScopeKeys={scope.setProjectScopeKeys}
              onToggleProjectScopeKey={scope.toggleProjectScopeKey}
              onOpenProjectSettings={(group) =>
                void router.navigate({
                  to: "/projects/$projectKey",
                  params: {
                    projectKey: getSidebarProjectSettingsKey(
                      group,
                      scope.groupingSettings,
                      scope.projects,
                    ),
                  },
                })
              }
              onOpenAddProject={() => openCommandPalette({ open: "add-project" })}
            />
          </div>
        ) : null}
      </div>
      <div
        role="group"
        aria-label={gt`Whose chats`}
        className="grid grid-cols-3 overflow-hidden rounded-xs border border-(--line-strong)"
      >
        {CHAT_LIST_OWNERS.map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={owner === id}
            className="h-6.5 min-w-0 cursor-pointer truncate border-s border-(--line-strong) px-1 text-xs font-semibold text-(--ink-secondary) first:border-s-0 hover:bg-(--bg-surface-2) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent-65) aria-pressed:bg-(--bg-surface-2) aria-pressed:text-(--ink-primary)"
            onClick={() => onOwnerChange(id)}
          >
            {owners[id]}
          </button>
        ))}
      </div>
      {picked.length > 0 ? (
        <button
          type="button"
          data-galaxy-chat-scope-clear=""
          className="flex h-6.5 min-w-0 cursor-pointer items-center gap-1.5 self-start rounded-xs bg-(--accent-15) px-2 text-xs text-(--accent-80) hover:text-(--ink-primary)"
          onClick={() => {
            if (scope.excludedEnvironmentIds.size > 0) scope.changeEnvironmentFilter(new Set());
            scope.setProjectScopeKeys([]);
          }}
        >
          <span className="sr-only">{gt`Show every project and computer.`} </span>
          <span className="min-w-0 truncate" dir="auto">
            {picked.join(", ")}
          </span>
          <XIcon className="size-3 shrink-0" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
