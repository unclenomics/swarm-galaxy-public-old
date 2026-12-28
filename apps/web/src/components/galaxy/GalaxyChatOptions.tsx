import { serviceTierSpeed } from "@t3tools/client-runtime/model-traits";
import { useGT } from "gt-react";
import { BotIcon, ChevronDownIcon, SlidersVerticalIcon, SlashIcon, ZapIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  Menu,
  MenuCheckboxItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type {
  AvailableModelEntry,
  GalaxyModelSpeedControls,
  GalaxySelectSpeedControl,
} from "./GalaxyChatView";
import { buildGalaxyThemeStyle, useGalaxyTheme } from "./galaxyTheme";

type Choice = GalaxySelectSpeedControl["choices"][number];

function ModelMark({ model }: { model: AvailableModelEntry | null }) {
  return model ? (
    <ProviderInstanceIcon
      driverKind={model.driver}
      displayName={model.providerLabel}
      iconClassName="size-4.5"
    />
  ) : (
    <BotIcon className="size-4.5" />
  );
}

function EffortMark({ choices, value }: { choices: readonly Choice[]; value: string | null }) {
  if (value === "auto" || value === "default") return <SlidersVerticalIcon className="size-4.5" />;
  const levels = choices.filter(({ id }) => id !== "auto" && id !== "default");
  const off = (id?: string) => id === "none" || id === "off";
  if (off(levels.at(-1)?.id)) levels.reverse();
  const count = Math.min(6, Math.max(3, levels.length));
  const index = levels.findIndex(({ id }) => id === value);
  const start = off(levels[0]?.id) ? 1 : 0;
  const filled = Math.round((count * (index + 1 - start)) / Math.max(1, levels.length - start));
  return (
    <svg className="size-5" viewBox="0 0 20 20" stroke="currentColor" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => {
        const step = 18 / count;
        const height = 5 + Math.round((10 * i) / (count - 1));
        return (
          <rect
            key={i}
            x={1.5 + i * step}
            y={17.5 - height}
            width={step - 2}
            height={height}
            rx="0.7"
            fill={i < filled ? "currentColor" : "none"}
          />
        );
      })}
    </svg>
  );
}

function SpeedMark({ choice }: { choice: Choice | undefined }) {
  const speed = serviceTierSpeed(choice);
  if (speed) {
    return (
      <span className="flex items-center">
        <ZapIcon className="size-4.5 fill-current" />
        {speed === "ultrafast" ? <ZapIcon className="-ms-2 size-3 fill-current" /> : null}
      </span>
    );
  }
  return (
    <svg
      className="size-5"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M3.1 16a8 8 0 1 1 13.8 0H3.1Z" />
      <path d="m4.4 7.3 1.2.8M10 4.6V6m5.6 1.3-1.2.8M10 12l-2-3" />
      <circle cx="10" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

function Picker(props: {
  kind: "model" | "effort" | "speed";
  label: string;
  detail: string;
  mark: ReactNode;
  caption?: string | undefined;
  hasTier?: boolean;
  hasFastMode?: boolean;
  children: ReactNode;
  themeStyle: CSSProperties;
}) {
  const name = `${props.label} · ${props.detail}`;
  const trigger = {
    "aria-label": name,
    "data-galaxy-picker": props.kind,
    "data-galaxy-model-select": props.kind === "model" ? "" : undefined,
    "data-galaxy-speed-reasoning": props.kind === "effort" ? "" : undefined,
    "data-galaxy-speed-tier": props.hasTier ? "" : undefined,
    "data-galaxy-speed-fast": props.hasFastMode ? "" : undefined,
  };
  const content = (
    <>
      <span key={props.detail} data-galaxy-mark="" aria-hidden="true">
        {props.mark}
      </span>
      {props.caption ? (
        <span className="min-w-0 truncate font-(family-name:--ge-font-mono) text-xs font-semibold text-(--ink-primary)">
          {props.caption}
        </span>
      ) : null}
      {props.children ? (
        <ChevronDownIcon className="size-3 shrink-0 text-(--ink-secondary)" aria-hidden="true" />
      ) : (
        <SlashIcon aria-hidden="true" className="absolute size-6" />
      )}
    </>
  );
  if (!props.children) {
    return (
      <SharedTooltipTrigger
        label={name}
        render={<button type="button" {...trigger} aria-disabled="true" />}
      >
        {content}
      </SharedTooltipTrigger>
    );
  }
  return (
    <Menu>
      <SharedTooltipTrigger
        label={name}
        className="wrap-anywhere"
        render={<MenuTrigger {...trigger} />}
      >
        {content}
      </SharedTooltipTrigger>
      <MenuPopup
        side="top"
        align="start"
        aria-label={props.label}
        style={props.themeStyle}
        data-galaxy-picker-menu={props.kind}
      >
        <div className="px-2 py-1.5 font-(family-name:--ge-font-mono) text-2xs font-semibold tracking-widest text-(--ink-secondary) uppercase">
          {props.label}
        </div>
        {props.children}
      </MenuPopup>
    </Menu>
  );
}

function ChoiceRow(props: { id: string; label: string; mark: ReactNode; detail?: string }) {
  return (
    <MenuRadioItem value={props.id} label={props.label} closeOnClick>
      <span className="flex items-center gap-2.5">
        <span className="flex w-5 shrink-0 justify-center" aria-hidden="true">
          {props.mark}
        </span>
        <span className="min-w-0 flex-1 wrap-anywhere">
          {props.label}
          {props.detail ? (
            <span className="block font-(family-name:--ge-font-mono) text-2xs text-(--ink-secondary)">
              {props.detail}
            </span>
          ) : null}
        </span>
        <MenuRadioItemIndicator />
      </span>
    </MenuRadioItem>
  );
}

export function GalaxyChatOptions({
  models,
  model,
  missingModel,
  controls: { reasoning, serviceTier, fastMode },
  onModelChange,
  onOptionChange,
}: {
  models: ReadonlyArray<AvailableModelEntry>;
  model: AvailableModelEntry | null;
  missingModel: string | undefined;
  controls: GalaxyModelSpeedControls;
  onModelChange: (key: string) => void;
  onOptionChange: (id: string, value: string | boolean) => void;
}) {
  const gt = useGT();
  const themeStyle = buildGalaxyThemeStyle(useGalaxyTheme());
  const unavailable = gt`Unavailable`;
  const modelName = model?.fullName ?? model?.name;
  const unavailableOption = modelName ? `${unavailable} · ${modelName}` : unavailable;
  const effortLabel = gt({ context: "heading for reasoning effort levels" })`Effort`;
  const speedLabel = gt`Speed`;
  const selectedEffort = reasoning?.choices.find((option) => option.id === reasoning.currentValue);
  const tier = serviceTier?.choices.find((option) => option.id === serviceTier.currentValue);
  const fastChoices = [
    { id: "default", label: gt({ context: "response speed" })`Standard` },
    { id: "fast", label: gt({ context: "response speed" })`Fast` },
  ] as const;
  const speed = serviceTier ? tier : fastMode ? fastChoices[fastMode.checked ? 1 : 0] : undefined;
  const speedDetail = [speed?.label ?? unavailableOption];
  if (serviceTier && fastMode) {
    speedDetail.push(`${fastMode.label} ${fastMode.checked ? gt`On` : gt`Off`}`);
  }
  return (
    <div data-galaxy-chat-options="" className="flex min-w-0 items-center gap-1.5">
      <Picker
        themeStyle={themeStyle}
        kind="model"
        label={gt`Model`}
        detail={
          model
            ? `${model.providerLabel} · ${modelName}`
            : [missingModel, unavailable].filter(Boolean).join(" · ")
        }
        caption={model?.name}
        mark={<ModelMark model={model} />}
      >
        {models.length > 0 ? (
          <MenuRadioGroup value={model?.key ?? ""} onValueChange={onModelChange}>
            {models.map((entry) => (
              <ChoiceRow
                key={entry.key}
                id={entry.key}
                mark={<ModelMark model={entry} />}
                label={entry.fullName ?? entry.name}
                detail={`${entry.providerLabel} · ${entry.slug}`}
              />
            ))}
          </MenuRadioGroup>
        ) : null}
      </Picker>
      <Picker
        themeStyle={themeStyle}
        kind="effort"
        label={effortLabel}
        detail={selectedEffort?.label ?? unavailableOption}
        mark={
          <EffortMark choices={reasoning?.choices ?? []} value={reasoning?.currentValue ?? null} />
        }
      >
        {reasoning ? (
          <MenuRadioGroup
            value={reasoning.currentValue}
            onValueChange={(id: string) => onOptionChange(reasoning.descriptorId, id)}
          >
            {reasoning.choices.map((choice) => (
              <ChoiceRow
                key={choice.id}
                id={choice.id}
                label={choice.label}
                mark={<EffortMark choices={reasoning.choices} value={choice.id} />}
              />
            ))}
          </MenuRadioGroup>
        ) : null}
      </Picker>
      <Picker
        themeStyle={themeStyle}
        kind="speed"
        hasTier={serviceTier !== null}
        hasFastMode={fastMode !== null}
        label={speedLabel}
        detail={speedDetail.join(" · ")}
        mark={
          <>
            <SpeedMark choice={speed} />
            {serviceTier && fastMode?.checked ? (
              <ZapIcon className="absolute -end-1.5 -top-0.5 size-3 fill-current stroke-(--bg-surface)" />
            ) : null}
          </>
        }
      >
        {serviceTier || fastMode ? (
          <>
            <MenuRadioGroup
              value={speed?.id}
              onValueChange={(id: string) => {
                if (serviceTier) onOptionChange(serviceTier.descriptorId, id);
                else if (fastMode) onOptionChange(fastMode.descriptorId, id === "fast");
              }}
            >
              {(serviceTier?.choices ?? fastChoices).map((choice) => (
                <ChoiceRow
                  key={choice.id}
                  id={choice.id}
                  label={choice.label}
                  mark={<SpeedMark choice={choice} />}
                />
              ))}
            </MenuRadioGroup>
            {serviceTier && fastMode ? (
              <>
                <MenuSeparator />
                <MenuCheckboxItem
                  checked={fastMode.checked}
                  onCheckedChange={(checked) => onOptionChange(fastMode.descriptorId, checked)}
                >
                  {fastMode.label}
                </MenuCheckboxItem>
              </>
            ) : null}
          </>
        ) : null}
      </Picker>
    </div>
  );
}
