import { part, plural, useGT } from "gt-react";
import {
  AppWindowIcon,
  BellIcon,
  ChevronDownIcon,
  LayoutDashboardIcon,
  PinIcon,
  RefreshCwIcon,
  TicketIcon,
  Trash2Icon,
  Undo2Icon,
  UsersIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { useVisibleThreadShells } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { stackedThreadToast } from "../ui/toastHelpers";
import { fillChats, type GalaxyFill, ticketsWithChats } from "./galaxyLayoutFill";
import {
  findLayout,
  galaxyLayouts,
  LAYOUT_BEFORE,
  type LayoutRequest,
  type SavedLayout,
  useGalaxyLayouts,
} from "./galaxyLayouts";
import type { GalaxyWindowId } from "./galaxyPaneWindows";
import { useGalaxyTicketLinks } from "./galaxyTicketLinks";

const UNDO_MS = 10_000;
const LISTED_TICKETS = 40;

const chatCount = ({ panes }: SavedLayout) =>
  [panes, ...(panes.windows ?? [])].reduce((sum, group) => sum + group.panes.length, 0);

function MenuRow({
  icon,
  label,
  detail,
  expanded,
  disabled,
  onClick,
  children,
}: {
  readonly icon?: ReactNode;
  readonly label: string;
  readonly detail?: string;
  readonly expanded?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-expanded={expanded}
      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60 [&_svg]:size-4 [&_svg]:shrink-0"
      onClick={onClick}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate" dir="auto">
        {label}
      </span>
      {detail === undefined ? null : (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{detail}</span>
      )}
      {children}
    </button>
  );
}

function SavedRow({
  layout,
  onOpen,
}: {
  readonly layout: SavedLayout;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const { name } = layout;
  const count = chatCount(layout);
  const windows = 1 + (layout.panes.windows?.length ?? 0);
  const chats = gt`${plural({ count }, { one: part`${{ count }} chat`, other: part`${{ count }} chats` })}`;
  const remove = () => {
    galaxyLayouts.remove(layout.id);
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Layout “${{ name }}” deleted`,
        timeout: UNDO_MS,
        actionProps: {
          children: gt`Undo`,
          onClick: () => {
            toastManager.close(toastId);
            galaxyLayouts.keep(layout);
          },
        },
      }),
    );
  };
  return (
    <li className="flex items-center" data-galaxy-layout={name}>
      <MenuRow
        label={name}
        detail={windows === 1 ? chats : gt`${{ chats }}, ${{ windows }} windows`}
        onClick={onOpen}
      />
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Save what is open now as “${{ name }}”`}
        title={gt`Save what is open now as “${{ name }}”`}
        onClick={() => galaxyLayouts.ask({ do: "save", name })}
      >
        <RefreshCwIcon />
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Delete “${{ name }}”`}
        title={gt`Delete “${{ name }}”`}
        onClick={remove}
      >
        <Trash2Icon />
      </Button>
    </li>
  );
}

function SaveForm() {
  const gt = useGT();
  const layouts = useGalaxyLayouts((state) => state.layouts);
  const [name, setName] = useState("");
  const replaces = findLayout(layouts, name) !== undefined;
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() === "") return;
        galaxyLayouts.ask({ do: "save", name });
        setName("");
      }}
    >
      <Input
        size="sm"
        value={name}
        maxLength={60}
        placeholder={gt`Name for what is open now`}
        aria-label={gt`Name for what is open now`}
        onChange={(event) => setName(event.target.value)}
      />
      <Button type="submit" size="sm" disabled={name.trim() === ""}>
        {replaces ? gt`Replace` : gt`Save`}
      </Button>
    </form>
  );
}

function TicketPicker({ onPick }: { readonly onPick: (ticket: string) => void }) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const names = useGalaxyTicketLinks((state) => state.names);
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const listed = ticketsWithChats(useVisibleThreadShells(true), names)
    .filter(({ ticket, name }) => {
      const text = `${ticket} ${name}`.toLocaleLowerCase();
      return words.every((word) => text.includes(word));
    })
    .slice(0, LISTED_TICKETS);
  return (
    <div className="flex flex-col gap-1 pt-1 pl-6">
      <Input
        size="sm"
        type="search"
        autoFocus
        value={query}
        placeholder={gt`Find a ticket`}
        aria-label={gt`Find a ticket`}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || !listed[0]) return;
          event.preventDefault();
          onPick(listed[0].ticket);
        }}
      />
      {listed.length === 0 ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">{gt`No ticket with that name has a chat.`}</p>
      ) : (
        <ul className="max-h-40 overflow-y-auto" aria-label={gt`Tickets with chats`}>
          {listed.map(({ ticket, name, count }) => (
            <li key={ticket} className="flex">
              <MenuRow
                label={name === ticket ? ticket : `${ticket} ${name}`}
                detail={String(count)}
                onClick={() => onPick(ticket)}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Heading({ children }: { readonly children: ReactNode }) {
  return <h3 className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">{children}</h3>;
}

function LayoutList({
  windowId,
  onNewWindow,
  onDone,
}: {
  readonly windowId: GalaxyWindowId;
  readonly onNewWindow: (() => void) | undefined;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const layouts = useGalaxyLayouts((state) => state.layouts);
  const before = useGalaxyLayouts((state) => state.before);
  const threads = useVisibleThreadShells(true);
  const lastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById);
  const [pickTicket, setPickTicket] = useState(false);
  const ask = (request: LayoutRequest) => {
    galaxyLayouts.ask(request);
    onDone();
  };
  const fill = (wanted: GalaxyFill) => ask({ do: "fill", fill: wanted, windowId });
  const countOf = (wanted: GalaxyFill) => fillChats(wanted, { threads, lastVisitedAt }).length;
  const pinned = countOf({ kind: "pinned" });
  const needsYou = countOf({ kind: "needs-you" });
  return (
    <div className="flex flex-col">
      {layouts.length === 0 ? (
        <p className="px-2 pb-2 text-xs text-muted-foreground">
          {gt`Save the chats that are open, with their places and windows, to bring them back later.`}
        </p>
      ) : (
        <ul className="max-h-56 overflow-y-auto pb-2" aria-label={gt`Saved layouts`}>
          {layouts.map((layout) => (
            <SavedRow
              key={layout.id}
              layout={layout}
              onOpen={() => ask({ do: "open", id: layout.id })}
            />
          ))}
        </ul>
      )}
      <div className="px-2">
        <SaveForm />
      </div>
      <Heading>{gt`Fill this window with`}</Heading>
      <div className="flex">
        <MenuRow
          icon={<PinIcon aria-hidden="true" />}
          label={gt`Pinned chats`}
          detail={String(pinned)}
          disabled={pinned === 0}
          onClick={() => fill({ kind: "pinned" })}
        />
      </div>
      <div className="flex">
        <MenuRow
          icon={<BellIcon aria-hidden="true" />}
          label={gt`Chats that need you`}
          detail={String(needsYou)}
          disabled={needsYou === 0}
          onClick={() => fill({ kind: "needs-you" })}
        />
      </div>
      <div className="flex">
        <MenuRow
          icon={<UsersIcon aria-hidden="true" />}
          label={gt`Workers running in the current sprint`}
          onClick={() => fill({ kind: "sprint" })}
        />
      </div>
      <div className="flex">
        <MenuRow
          icon={<TicketIcon aria-hidden="true" />}
          label={gt`The chats of one ticket`}
          expanded={pickTicket}
          onClick={() => setPickTicket(!pickTicket)}
        >
          <ChevronDownIcon aria-hidden="true" className={pickTicket ? "rotate-180" : undefined} />
        </MenuRow>
      </div>
      {pickTicket ? <TicketPicker onPick={(ticket) => fill({ kind: "ticket", ticket })} /> : null}
      {before === null && onNewWindow === undefined ? null : (
        <div className="mt-2 flex flex-col border-t border-border pt-1">
          {before === null ? null : (
            <div className="flex">
              <MenuRow
                icon={<Undo2Icon aria-hidden="true" />}
                label={gt`Back to what was open before`}
                onClick={() => ask({ do: "open", id: LAYOUT_BEFORE })}
              />
            </div>
          )}
          {onNewWindow === undefined ? null : (
            <div className="flex">
              <MenuRow
                icon={<AppWindowIcon aria-hidden="true" />}
                label={gt`New Chat window`}
                onClick={() => {
                  onDone();
                  onNewWindow();
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Saves the chats that are open under a name, brings them back, or fills the window by itself. */
export function GalaxyLayoutMenu({
  windowId,
  onNewWindow,
}: {
  readonly windowId: GalaxyWindowId;
  readonly onNewWindow?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const label = gt`Chat layouts`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        side="bottom"
        label={label}
        render={
          <PopoverTrigger
            render={
              <button
                type="button"
                // oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-dock-btn selector is defined in ./galaxyTheme.css
                className="ge-dock-btn shrink-0 @max-[33rem]:hidden!"
                aria-label={label}
                data-galaxy-layouts=""
              />
            }
          />
        }
      >
        <LayoutDashboardIcon className="size-3.5" aria-hidden="true" />
      </SharedTooltipTrigger>
      <PopoverPopup align="start" className="w-80 max-w-[calc(100vw-2rem)]" padding="compact">
        <PopoverTitle className="mx-2 mb-1">{label}</PopoverTitle>
        <LayoutList windowId={windowId} onNewWindow={onNewWindow} onDone={() => setOpen(false)} />
      </PopoverPopup>
    </Popover>
  );
}
