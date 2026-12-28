import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import {
  useConnectedEnvironmentIds,
  useEnvironment,
  useEnvironments,
} from "../../state/environments";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { type SharingComputer, sharingComputers } from "./sharingComputers";

const ONLY_HERE = "only-here";
const EVERYWHERE = "everywhere";

/** Which linked computers use a provider, and whether each has its latest settings. */
export function SharedProviderSection({
  environmentId,
  instanceId,
  name,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
  readonly canWrite: boolean;
}) {
  const gt = useGT();
  const sharing = useEnvironmentSettings(environmentId).providerSharing;
  const { self, providers, local, own } = sharing;
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const { environments } = useEnvironments();
  const connectedIds = useConnectedEnvironmentIds();
  const driver =
    useEnvironment(environmentId)?.serverConfig?.settings.providerInstances[instanceId]?.driver;
  if (self === null) return null;

  if (own.includes(instanceId)) {
    const matches = Object.entries(providers).filter(([, shared]) => shared.driver === driver);
    return (
      <SettingsSection title={gt`Linked computers`}>
        <SettingsRow
          title={gt`Only on this computer`}
          description={gt`Share it, or pick the provider it already is on your other computers.`}
          control={
            <Select
              value={ONLY_HERE}
              disabled={!canWrite}
              onValueChange={(value) => {
                if (value === null || value === ONLY_HERE) return;
                updateSettings({
                  shareOwnProvider: {
                    instanceId,
                    as: value === EVERYWHERE ? null : ProviderInstanceId.make(value),
                  },
                });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-72"
                aria-label={gt`Share ${{ provider: name }}`}
              >
                <SelectValue>{gt`Not shared`}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={ONLY_HERE}>{gt`Not shared`}</SelectItem>
                <SelectItem value={EVERYWHERE}>{gt`Share with every computer`}</SelectItem>
                {matches.map(([key, shared]) => (
                  <SelectItem key={key} value={key}>
                    {gt`Same as ${{ provider: shared.name.value ?? key }}`}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>
    );
  }

  const key = Object.keys(local).find(
    (entry) => local[ProviderInstanceId.make(entry)] === instanceId,
  );
  const shared = key === undefined ? undefined : providers[ProviderInstanceId.make(key)];
  if (key === undefined || shared === undefined) return null;
  const stateText = ({ state, waitsFor }: SharingComputer) => {
    if (!shared.enabled.value) return gt`Off on every computer`;
    if (state === "synced") return gt`Up to date`;
    if (state === "outdated") return gt`Needs a Swarm Galaxy update to share providers`;
    if (state === "waiting") {
      return gt`Gets the latest settings when ${{ computer: waitsFor }} is back online`;
    }
    return undefined;
  };
  const computers = sharingComputers({ environmentId, sharing, environments, connectedIds });
  return (
    <SettingsSection
      title={gt`Linked computers`}
      description={
        <T>
          The name, color, on/off switch and models are the same on every linked computer. Sign-ins
          stay on each one.
        </T>
      }
    >
      {computers.map((computer) => (
        <SettingsRow
          key={computer.environmentId}
          title={computer.label}
          description={stateText(computer)}
          control={
            <Switch
              checked={shared.enabled.value && !shared.offOn.value.includes(computer.environmentId)}
              disabled={!canWrite || !shared.enabled.value}
              onCheckedChange={(checked) =>
                updateSettings({
                  setSharedProviderOff: {
                    provider: ProviderInstanceId.make(key),
                    environmentId: computer.environmentId,
                    off: !checked,
                  },
                })
              }
              aria-label={gt`Use ${{ provider: name }} on ${{ computer: computer.label }}`}
            />
          }
        />
      ))}
    </SettingsSection>
  );
}
