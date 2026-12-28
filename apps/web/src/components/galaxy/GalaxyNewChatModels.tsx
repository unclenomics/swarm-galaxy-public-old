import { useAtomValue } from "@effect/atom-react";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { type ReactNode, use } from "react";
import { createPortal } from "react-dom";

import type { AppModelOption } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { draftFanoutStartingAtom } from "../chat/chatViewSend";
import { describeComposerEffort } from "../chat/ComposerModelEffort";
import { resolveModelPickerSelectedModel } from "../chat/ModelPickerContent";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import type { TraitsSelectionInput } from "../chat/TraitsPicker";
import { NewChatChip, NewChatModelSlotContext, NewChatNote, NewChatRow } from "./GalaxyNewChatRow";

export interface NewChatModelsProps {
  /** Names this chat to the count of chats one message is starting. */
  readonly routeKey: string;
  /** Every model the message goes to; one unless several were added. */
  readonly selections: ReadonlyArray<ModelSelection>;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly traitsOf: (
    selection: ModelSelection,
    entry: ProviderInstanceEntry,
  ) => TraitsSelectionInput | null;
  readonly disabled: boolean;
  readonly onEdit: () => void;
  readonly onRemove: (instanceId: ProviderInstanceId, model: string) => void;
  /** T3's model picker with another trigger; null where one message goes to one model only. */
  readonly addPicker: ReactNode;
}

/** The models a new chat goes to, each with its effort and speed. */
export function NewChatModels(props: NewChatModelsProps) {
  const slot = use(NewChatModelSlotContext);
  if (!slot?.element) return null;
  return createPortal(
    <ModelsRow {...props} addPicker={slot.offersSeveral ? props.addPicker : null} />,
    slot.element,
  );
}

function ModelsRow({
  routeKey,
  selections,
  entries,
  modelOptionsByInstance,
  traitsOf,
  disabled,
  onEdit,
  onRemove,
  addPicker,
}: NewChatModelsProps) {
  const gt = useGT();
  const m = useMessages();
  const starting = useAtomValue(draftFanoutStartingAtom(routeKey));
  const several = selections.length > 1;
  return (
    <>
      <NewChatRow
        name="model"
        label={several ? <T>Models</T> : <T context="the AI model a chat uses">Model</T>}
      >
        {selections.map((selection) => {
          const entry = entries.find((each) => each.instanceId === selection.instanceId);
          const model = resolveModelPickerSelectedModel({
            driverKind: entry?.driverKind,
            model: selection.model,
            options: modelOptionsByInstance.get(selection.instanceId) ?? [],
          });
          const name = model
            ? getTriggerDisplayModelName(model, entry?.driverKind)
            : selection.model;
          const { detail } = describeComposerEffort(
            entry ? traitsOf(selection, entry) : null,
            "label",
            "xs",
            m,
          );
          return (
            <span
              key={`${selection.instanceId}:${selection.model}`}
              data-new-chat-model={selection.model}
              className="flex min-w-0 max-w-full items-center"
            >
              <NewChatChip
                pressed
                disabled={disabled}
                onClick={onEdit}
                aria-label={
                  detail
                    ? gt`Model: ${{ name }}, ${{ detail }}. Change it.`
                    : gt`Model: ${{ name }}. Change it.`
                }
                className={several ? "rounded-e-none" : undefined}
              >
                {entry ? (
                  <ProviderInstanceIcon
                    driverKind={entry.driverKind}
                    displayName={entry.displayName}
                    accentColor={entry.accentColor}
                    acpRegistryAgentId={entry.acpRegistryAgentId}
                    acpRegistryIconUrl={entry.acpRegistryIconUrl}
                    size="compact"
                    className="h-3.5"
                    iconClassName="size-3.5"
                  />
                ) : null}
                <span className="min-w-0 truncate">{name}</span>
                {detail ? <span className="min-w-0 truncate opacity-70">{detail}</span> : null}
              </NewChatChip>
              {several ? (
                <NewChatChip
                  pressed
                  disabled={disabled}
                  aria-label={gt`Remove ${{ name }}`}
                  className="shrink-0 rounded-s-none border-s-0 px-1"
                  onClick={() => onRemove(selection.instanceId, selection.model)}
                >
                  <XIcon aria-hidden className="size-3" />
                </NewChatChip>
              ) : null}
            </span>
          );
        })}
        {addPicker}
      </NewChatRow>
      {starting > 0 ? (
        <NewChatNote>
          <span role="status">
            {gt`${plural(
              { count: starting },
              {
                one: part`Starting ${{ count: starting }} chat…`,
                other: part`Starting ${{ count: starting }} chats…`,
              },
            )}`}
          </span>
        </NewChatNote>
      ) : several ? (
        <NewChatNote>
          <T>Each model gets its own chat, side by side, with the same first message.</T>
        </NewChatNote>
      ) : null}
    </>
  );
}
