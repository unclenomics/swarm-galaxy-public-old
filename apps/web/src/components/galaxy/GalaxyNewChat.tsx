import { isTriagePrompt } from "@t3tools/shared/triagePrompt";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useMessages } from "gt-react";
import type { ComponentProps, ReactNode } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useEnvironments } from "../../state/environments";
import { resolveCompatibleRuntimeMode, runtimeModeConfig } from "../chat/runtimeModeConfig";
import { TriageDraftHero } from "../chat/TriageDraftHero";
import { ComposerContextPermissions } from "../ComposerContextPermissions";
import { NewChatRow } from "./GalaxyNewChatRow";

/** What the chat may do without asking, said in words beside T3's own menu for it. */
export function NewChatPermissions(props: ComponentProps<typeof ComposerContextPermissions>) {
  const m = useMessages();
  const { mode } = resolveCompatibleRuntimeMode(props.runtimeMode, props.supportedRuntimeModes);
  return (
    <NewChatRow name="permissions" label={<T>May do</T>}>
      <ComposerContextPermissions {...props} />
      <span className="min-w-0 text-muted-foreground">
        {m(runtimeModeConfig[mode].description)}
      </span>
    </NewChatRow>
  );
}

/**
 * A chat before its first message, in a pane: every choice on its own line, already made. The
 * composer sits under it, so one can type and send at once.
 */
export function GalaxyNewChat({
  draftId,
  environmentId,
  children,
}: {
  readonly draftId: DraftId;
  readonly environmentId: EnvironmentId;
  readonly children: ReactNode;
}) {
  const { environments } = useEnvironments();
  // A boolean, so typing does not draw the rows again.
  const isReport = useComposerDraftStore((store) =>
    isTriagePrompt(store.getComposerDraft(draftId)?.prompt ?? ""),
  );
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  return (
    <div
      data-new-chat=""
      className="@container/new-chat pointer-events-auto flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-gutter-both"
    >
      <div className="m-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-2 px-3 py-2 @xl/new-chat:gap-3 @xl/new-chat:py-4">
        {isReport ? (
          <TriageDraftHero
            machineLabel={environment?.label ?? null}
            serverVersion={environment?.serverConfig?.environment.serverVersion ?? null}
            connected={environment?.connection.phase === "connected"}
          />
        ) : (
          <h1 className="font-normal text-foreground text-lg tracking-tight @xl/new-chat:text-2xl">
            <T>What should we work on?</T>
          </h1>
        )}
        {children}
      </div>
    </div>
  );
}
