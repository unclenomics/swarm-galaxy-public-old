import { useGT } from "gt-react";

import { environmentSupportsGalaxyBoard } from "../galaxy/galaxyShell";
import { useBoardEnvironment } from "../galaxy/galaxyBoardEnvironment";
import { useEnvironments } from "../../state/environments";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const AUTOMATIC = "automatic";

/** The computers that could show a board, when there is a choice to make. */
export function useBoardChoices() {
  const { environments } = useEnvironments();
  const { chosenId } = useBoardEnvironment();
  const offered = environments.filter(
    (entry) => entry.environmentId === chosenId || environmentSupportsGalaxyBoard(entry),
  );
  return offered.length < 2 ? [] : offered;
}

/** Which computer's board this app opens. */
export function BoardEnvironmentSetting() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { automatic, chosenId, choose } = useBoardEnvironment();
  const offered = useBoardChoices();
  if (offered.length === 0) return null;
  const chosen = offered.find((entry) => entry.environmentId === chosenId);
  const inUse = (automatic.environment ?? automatic.missing)?.label;
  const automaticLabel =
    inUse === undefined ? gt`Automatic` : gt`Automatic (${{ computer: inUse }})`;
  return (
    <SettingsRow
      {...searchableSetting("board-environment")}
      description={gt`The computer whose Swarm Galaxy board opens in this app.`}
      control={
        <Select
          value={chosen?.environmentId ?? AUTOMATIC}
          onValueChange={(value) => {
            if (value !== null) choose(value === AUTOMATIC ? null : value);
          }}
        >
          <SelectTrigger size="sm" className="w-auto max-w-72" aria-label={gt`Swarm Galaxy board`}>
            <SelectValue>{chosen?.label ?? automaticLabel}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={AUTOMATIC}>{automaticLabel}</SelectItem>
            {offered.map((entry) => (
              <SelectItem key={entry.environmentId} value={entry.environmentId}>
                {entry.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
