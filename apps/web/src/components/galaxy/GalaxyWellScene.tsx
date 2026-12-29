import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { GalaxyControlRoom, GalaxyMachineId, GalaxyOps } from "@t3tools/contracts/galaxy";
import { useGT } from "gt-react";
import {
  AlertTriangleIcon,
  BotIcon,
  ClapperboardIcon,
  MessagesSquareIcon,
  OrbitIcon,
  RadioIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

type ControlRoom = typeof GalaxyControlRoom.Type;
type Operations = typeof GalaxyOps.Type;
type Machine = ControlRoom["machines"][number];

export type WellFocus = "all" | GalaxyMachineId;

interface SelectedSeat {
  readonly kind: "slot" | "alien";
  readonly machineId: GalaxyMachineId;
  readonly environmentId: EnvironmentId | null;
  readonly slotId?: string | undefined;
  readonly title: string;
  readonly subtitle: string;
  readonly threadId?: string | undefined;
}

const MACHINE_POSITIONS: Readonly<
  Record<GalaxyMachineId, { readonly x: number; readonly y: number; readonly short: string }>
> = {
  desktop: { x: 185, y: 112, short: "PC1" },
  laptop: { x: 535, y: 112, short: "PC2" },
  deck: { x: 360, y: 244, short: "DECK" },
};

function satellitePoint(
  cx: number,
  cy: number,
  radius: number,
  index: number,
  total: number,
  startAngleDeg: number,
) {
  const spread = total <= 1 ? 0 : Math.min(220, (total - 1) * 44);
  const angleDeg =
    total <= 1 ? startAngleDeg : startAngleDeg - spread / 2 + (spread * index) / (total - 1);
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + Math.cos(rad) * radius,
    y: cy + Math.sin(rad) * radius,
  };
}

export function GalaxyWellScene({
  room,
  ops,
  focus,
  onFocusChange,
  onOpenReview,
  onOpenThread,
}: {
  readonly room: ControlRoom;
  readonly ops: Operations | null;
  readonly focus: WellFocus;
  readonly onFocusChange: (focus: WellFocus) => void;
  readonly onOpenReview: () => void;
  readonly onOpenThread?: ((environmentId: EnvironmentId, threadId: string) => void) | undefined;
}) {
  const gt = useGT();
  const [selected, setSelected] = useState<SelectedSeat | null>(null);

  const machineNames: Record<GalaxyMachineId, string> = {
    desktop: gt`PC 1 · Desktop`,
    laptop: gt`PC 2 · Laptop`,
    deck: gt`PC 3 · Steam Deck`,
  };

  const onlineCount = room.machines.filter((machine) => machine.online).length;
  const totalSlots = room.machines.reduce(
    (sum, machine) => sum + machine.slots.filter((slot) => slot.mode !== "off").length,
    0,
  );
  const activeSeats = room.machines.reduce(
    (sum, machine) => sum + machine.slots.filter((slot) => slot.leases.length > 0).length,
    0,
  );
  const freeSeats = room.machines.reduce(
    (sum, machine) =>
      sum +
      (machine.online
        ? machine.slots.filter((slot) => slot.mode !== "off" && slot.leases.length === 0).length
        : 0),
    0,
  );

  const alienWorkers = room.machines.flatMap((machine) =>
    (machine.node?.workers ?? [])
      .filter((worker) => worker.source !== "t3")
      .map((worker) => ({
        machineId: machine.id,
        environmentId: machine.node?.environmentId ?? null,
        worker,
      })),
  );

  const pendingReviews = ops?.pending.length ?? 0;
  const openBlockers = ops?.blocks.length ?? 0;

  const focusChoices: ReadonlyArray<{ readonly id: WellFocus; readonly label: string }> = [
    { id: "all", label: gt`All` },
    { id: "desktop", label: gt`PC 1` },
    { id: "laptop", label: gt`PC 2` },
    { id: "deck", label: gt`Deck` },
  ];

  const isMachineHighlighted = (machine: Machine) => focus === "all" || focus === machine.id;

  return (
    <section
      aria-label={gt`Galaxy Well`}
      data-galaxy-well-scene=""
      className="relative overflow-hidden rounded-xl border border-primary/30 bg-card text-card-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-primary/10 text-primary">
            <OrbitIcon aria-hidden="true" className="size-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-base font-semibold tracking-tight">{gt`Galaxy Well`}</h2>
              <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-2xs font-medium text-primary">
                <RadioIcon aria-hidden="true" className="size-3" />
                {gt`Live`}
              </span>
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {gt`${{ online: onlineCount }} of ${{ total: room.machines.length }} machines online · ${{ active: activeSeats }} active seats`}
            </p>
          </div>
        </div>
        <div
          role="group"
          aria-label={gt`Focus machine in Galaxy Well`}
          className="flex flex-wrap items-center gap-1"
        >
          {focusChoices.map((choice) => (
            <Button
              key={choice.id}
              size="xs"
              variant={focus === choice.id ? "secondary" : "ghost"}
              aria-pressed={focus === choice.id}
              onClick={() => onFocusChange(choice.id)}
            >
              {choice.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="relative bg-background/40 px-2 py-2 sm:px-4">
        <svg
          viewBox="0 0 720 300"
          role="img"
          aria-label={gt`Orbital map of PC 1, PC 2, Steam Deck, active worker seats, and external workers`}
          className="mx-auto block h-auto max-h-[16.5rem] w-full max-w-[48rem] select-none"
        >
          <defs>
            <radialGradient id="galaxy-well-core" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="var(--color-primary)" stopOpacity="0.34" />
              <stop offset="60%" stopColor="var(--color-primary)" stopOpacity="0.08" />
              <stop offset="100%" stopColor="var(--color-primary)" stopOpacity="0" />
            </radialGradient>
          </defs>

          <circle cx="360" cy="150" r="134" fill="url(#galaxy-well-core)" />
          <ellipse
            cx="360"
            cy="150"
            rx="275"
            ry="118"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.12"
            strokeDasharray="4 6"
          />
          <ellipse
            cx="360"
            cy="150"
            rx="192"
            ry="88"
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.18"
          />
          <circle
            cx="360"
            cy="150"
            r="46"
            fill="var(--color-card)"
            stroke="var(--color-primary)"
            strokeOpacity="0.45"
            strokeWidth="1.5"
          />
          <text
            x="360"
            y="145"
            textAnchor="middle"
            fill="currentColor"
            fontSize="13"
            fontWeight="700"
          >
            {activeSeats}/{totalSlots}
          </text>
          <text
            x="360"
            y="162"
            textAnchor="middle"
            fill="currentColor"
            fillOpacity="0.65"
            fontSize="9.5"
          >
            {gt`SEATS`}
          </text>

          {room.machines.map((machine) => {
            const pos = MACHINE_POSITIONS[machine.id];
            const highlighted = isMachineHighlighted(machine);
            const activeMachineSlots = machine.slots.filter((slot) => slot.leases.length > 0);
            const enabledMachineSlots = machine.slots.filter((slot) => slot.mode !== "off");
            const workersByThread = new Map(
              (machine.node?.workers ?? []).map((worker) => [worker.threadId, worker]),
            );
            const cpuPct =
              machine.node?.resources.cpuUtilization != null
                ? `${Math.round(machine.node.resources.cpuUtilization * 100)}%`
                : null;
            const satStartAngle =
              machine.id === "desktop" ? 195 : machine.id === "laptop" ? -15 : 90;

            return (
              <g key={machine.id} opacity={highlighted ? 1 : 0.32}>
                <line
                  x1="360"
                  y1="150"
                  x2={pos.x}
                  y2={pos.y}
                  stroke={machine.online ? "var(--color-primary)" : "currentColor"}
                  strokeOpacity={machine.online ? 0.35 : 0.14}
                  strokeWidth={focus === machine.id ? 2 : 1.25}
                  strokeDasharray={machine.online ? undefined : "4 4"}
                />

                {activeMachineSlots.map((slot, index) => {
                  const pt = satellitePoint(
                    pos.x,
                    pos.y,
                    58,
                    index,
                    activeMachineSlots.length,
                    satStartAngle,
                  );
                  const lease = slot.leases[0];
                  const worker = lease ? workersByThread.get(lease.thread_id) : undefined;
                  const label = (lease?.task_id || slot.id).slice(0, 10);
                  const isSelected =
                    selected?.kind === "slot" &&
                    selected.machineId === machine.id &&
                    selected.slotId === slot.id;
                  return (
                    <g
                      key={slot.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`${machineNames[machine.id]} ${slot.id} ${lease?.task_id || lease?.owner || ""}`}
                      className="cursor-pointer"
                      onClick={() =>
                        setSelected({
                          kind: "slot",
                          machineId: machine.id,
                          environmentId: machine.node?.environmentId ?? null,
                          slotId: slot.id,
                          title: lease?.task_id || lease?.owner || slot.id,
                          subtitle: worker
                            ? [worker.model, worker.status].filter(Boolean).join(" · ")
                            : lease?.owner || slot.mode,
                          threadId: lease?.thread_id || undefined,
                        })
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelected({
                            kind: "slot",
                            machineId: machine.id,
                            environmentId: machine.node?.environmentId ?? null,
                            slotId: slot.id,
                            title: lease?.task_id || lease?.owner || slot.id,
                            subtitle: worker
                              ? [worker.model, worker.status].filter(Boolean).join(" · ")
                              : lease?.owner || slot.mode,
                            threadId: lease?.thread_id || undefined,
                          });
                        }
                      }}
                    >
                      <line
                        x1={pos.x}
                        y1={pos.y}
                        x2={pt.x}
                        y2={pt.y}
                        stroke="var(--color-primary)"
                        strokeOpacity="0.45"
                        strokeWidth="1"
                      />
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={isSelected ? 12 : 9.5}
                        fill="var(--color-primary)"
                        fillOpacity="0.22"
                        stroke="var(--color-primary)"
                        strokeWidth={isSelected ? 2 : 1.25}
                      />
                      <circle cx={pt.x} cy={pt.y} r="3.2" fill="var(--color-primary)" />
                      <text
                        x={pt.x}
                        y={pt.y + 20}
                        textAnchor="middle"
                        fill="currentColor"
                        fontSize="9"
                        fontFamily="ui-monospace, SFMono-Regular, monospace"
                      >
                        {label}
                      </text>
                    </g>
                  );
                })}

                <g
                  role="button"
                  tabIndex={0}
                  aria-label={`${machineNames[machine.id]} (${machine.online ? gt`Online` : gt`Offline`})`}
                  className="cursor-pointer"
                  onClick={() => onFocusChange(focus === machine.id ? "all" : machine.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onFocusChange(focus === machine.id ? "all" : machine.id);
                    }
                  }}
                >
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r="31"
                    fill="var(--color-card)"
                    stroke={machine.online ? "var(--color-primary)" : "currentColor"}
                    strokeOpacity={machine.online ? 0.85 : 0.25}
                    strokeWidth={focus === machine.id ? 2.5 : 1.5}
                  />
                  <circle
                    cx={pos.x + 21}
                    cy={pos.y - 21}
                    r="5"
                    fill={machine.online ? "var(--color-primary)" : "currentColor"}
                    fillOpacity={machine.online ? 1 : 0.3}
                  />
                  <text
                    x={pos.x}
                    y={pos.y - 3}
                    textAnchor="middle"
                    fill="currentColor"
                    fontSize="11"
                    fontWeight="700"
                  >
                    {pos.short}
                  </text>
                  <text
                    x={pos.x}
                    y={pos.y + 11}
                    textAnchor="middle"
                    fill="currentColor"
                    fillOpacity="0.72"
                    fontSize="9.5"
                    fontFamily="ui-monospace, SFMono-Regular, monospace"
                  >
                    {activeMachineSlots.length}/{enabledMachineSlots.length}
                    {cpuPct ? ` · ${cpuPct}` : ""}
                  </text>
                </g>
              </g>
            );
          })}

          {alienWorkers.slice(0, 6).map((entry, index) => {
            const pt = satellitePoint(360, 150, 265, index, Math.min(alienWorkers.length, 6), -90);
            const cy = Math.max(24, Math.min(276, 150 + (pt.y - 150) * 0.43));
            const isSelected =
              selected?.kind === "alien" && selected.threadId === entry.worker.threadId;
            return (
              <g
                key={`${entry.machineId}:${entry.worker.threadId}`}
                role="button"
                tabIndex={0}
                aria-label={`${gt`Alien worker`} ${entry.worker.title || entry.worker.threadId}`}
                className="cursor-pointer"
                onClick={() =>
                  setSelected({
                    kind: "alien",
                    machineId: entry.machineId,
                    environmentId: entry.environmentId,
                    title: entry.worker.title || entry.worker.threadId,
                    subtitle: [entry.worker.source, entry.worker.model, entry.worker.status]
                      .filter(Boolean)
                      .join(" · "),
                    threadId: entry.worker.threadId,
                  })
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setSelected({
                      kind: "alien",
                      machineId: entry.machineId,
                      environmentId: entry.environmentId,
                      title: entry.worker.title || entry.worker.threadId,
                      subtitle: [entry.worker.source, entry.worker.model, entry.worker.status]
                        .filter(Boolean)
                        .join(" · "),
                      threadId: entry.worker.threadId,
                    });
                  }
                }}
              >
                <polygon
                  points={`${pt.x},${cy - 8} ${pt.x + 8},${cy} ${pt.x},${cy + 8} ${pt.x - 8},${cy}`}
                  fill="var(--color-accent)"
                  stroke="var(--color-primary)"
                  strokeWidth={isSelected ? 2 : 1.2}
                />
              </g>
            );
          })}
        </svg>
      </div>

      {selected ? (
        <div
          role="region"
          aria-label={gt`Selected worker details`}
          className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-accent/30 px-4 py-2.5 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2">
            <BotIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
            <span className="font-mono font-semibold">
              {selected.slotId ? `${selected.slotId} · ` : ""}
              {selected.title}
            </span>
            <span className="truncate text-muted-foreground">
              {machineNames[selected.machineId]} · {selected.subtitle}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {selected.kind === "slot" &&
            selected.environmentId &&
            selected.threadId &&
            onOpenThread ? (
              <Button
                size="xs"
                variant="secondary"
                onClick={() => onOpenThread(selected.environmentId!, selected.threadId!)}
              >
                <MessagesSquareIcon />
                {gt`Open in Chat`}
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Close selection`}
              onClick={() => setSelected(null)}
            >
              <XIcon />
            </Button>
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2 border-t border-border/70 px-4 py-2.5 text-xs sm:grid-cols-4">
        <div className="min-w-0">
          <span className="block text-muted-foreground">{gt`Machines online`}</span>
          <span className="font-mono text-sm font-semibold">
            {onlineCount}/{room.machines.length}
          </span>
        </div>
        <div className="min-w-0">
          <span className="block text-muted-foreground">{gt`Seats active / free`}</span>
          <span className="font-mono text-sm font-semibold">
            {activeSeats} / {freeSeats}
          </span>
        </div>
        <div className="min-w-0">
          <span className="block text-muted-foreground">{gt`Alien workers`}</span>
          <span className="font-mono text-sm font-semibold">{alienWorkers.length}</span>
        </div>
        <div className="min-w-0">
          <span className="block text-muted-foreground">{gt`Review & blockers`}</span>
          <button
            type="button"
            onClick={onOpenReview}
            className={cn(
              "inline-flex items-center gap-1.5 font-mono text-sm font-semibold hover:underline",
              pendingReviews + openBlockers > 0 ? "text-primary" : "text-foreground",
            )}
          >
            {openBlockers > 0 ? (
              <AlertTriangleIcon aria-hidden="true" className="size-3.5 text-warning" />
            ) : (
              <ClapperboardIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
            )}
            {pendingReviews} / {openBlockers}
          </button>
        </div>
      </div>
    </section>
  );
}
