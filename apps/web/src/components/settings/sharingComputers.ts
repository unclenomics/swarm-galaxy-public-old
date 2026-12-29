import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderSharing, ProviderSharingMachine } from "@t3tools/contracts/providerSharing";

interface KnownEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly serverConfig: {
    readonly settings: { readonly providerSharing: ProviderSharing };
  } | null;
}

export interface SharingComputer {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** `null` when this app has no way to tell. */
  readonly state: ProviderSharingMachine["state"] | null;
  /** The computer whose return a waiting one needs. */
  readonly waitsFor: string;
}

/**
 * The computers that share one provider list, seen from the one whose settings are open. Only the
 * computer that keeps them in step knows how the others stand, and what it last said is out of
 * date once it cannot be reached.
 */
export function sharingComputers(input: {
  readonly environmentId: EnvironmentId;
  readonly sharing: Pick<ProviderSharing, "hub" | "machines">;
  readonly environments: ReadonlyArray<KnownEnvironment>;
  readonly connectedIds: ReadonlyArray<EnvironmentId>;
}): ReadonlyArray<SharingComputer> {
  const { environmentId, sharing, environments, connectedIds } = input;
  const find = (id: EnvironmentId) => environments.find((entry) => entry.environmentId === id);
  const labelOf = (id: EnvironmentId, fallback: string) => find(id)?.label ?? fallback;
  const isHub = Object.keys(sharing.machines).length > 0 || sharing.hub === null;
  const hubId = isHub ? environmentId : sharing.hub!.environmentId;
  const hubLabel = labelOf(hubId, sharing.hub?.label ?? hubId);
  const hub = find(hubId);
  const hubReached = isHub || connectedIds.includes(hubId);
  const machines = isHub ? sharing.machines : hub?.serverConfig?.settings.providerSharing.machines;
  const computers: SharingComputer[] = [
    {
      environmentId: hubId,
      label: hubLabel,
      state: hubReached ? "synced" : hub === undefined ? null : "waiting",
      waitsFor: hubLabel,
    },
    ...Object.entries(machines ?? {}).map(([rawId, machine]): SharingComputer => {
      const id = rawId as EnvironmentId;
      const label = labelOf(id, machine.label);
      if (hubReached || machine.state === "outdated") {
        return { environmentId: id, label, state: machine.state, waitsFor: label };
      }
      return {
        environmentId: id,
        label,
        state: id === environmentId ? "synced" : "waiting",
        waitsFor: hubLabel,
      };
    }),
  ];
  if (computers.some((entry) => entry.environmentId === environmentId)) return computers;
  const label = labelOf(environmentId, environmentId);
  return [...computers, { environmentId, label, state: "synced", waitsFor: label }];
}
