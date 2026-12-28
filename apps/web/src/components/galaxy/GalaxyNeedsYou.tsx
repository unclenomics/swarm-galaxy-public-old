import { useAtomValue } from "@effect/atom-react";
import { formatCompactRelativeElapsed } from "@t3tools/client-runtime/relative-time";
import { requestTimeLeft } from "@t3tools/client-runtime/secret-request";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { ClipboardListIcon, XIcon } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { requestConfirmDialog } from "../../confirmDialog";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useNowSecond } from "../../hooks/useNowSecond";
import type { MessageResolver } from "../../i18n/messages";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import { PortalContainerContext, usePortalContainer } from "../ui/portal-container";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { FinishedChats, NeedsYouNotices } from "./GalaxyNeedsYouNotices";
import { OtherRequest, useOtherTitle } from "./GalaxyNeedsYouOthers";
import { AnsweringContext, ChatRequests } from "./GalaxyRequests";
import { SignInAllRow } from "./GalaxySignIn";
import { forgetNeedsYouBoards, showNeedsYouCountOnBoards } from "./galaxyNeedsYouBoard";
import { buildGalaxyThemeStyle, useGalaxyTheme } from "./galaxyTheme";
import "./galaxyTheme.css";
import { holdNeedsYouOrder, orderNeedsYou } from "./needsYou.logic";
import {
  isWaiting,
  mountNeedsYouWindow,
  needsYouCountAtom,
  needsYouEntriesAtom,
  type NeedsYouEntry,
  type NeedsYouPlace,
  openNeedsYou,
  useNeedsYouList,
} from "./needsYouState";

export { openNeedsYou };

const SETTLE_MS = 600;
/** A pause this long says the user has seen that the field they typed in is gone. */
const TYPING_PAUSE_MS = 1_000;
/** While an element with this mark has the focus, the chats leave the keys alone. */
const NO_CHAT_KEYS = "data-keybinding-capture";
const TRAY = "[data-needs-you-list]";
const CARD = "[data-needs-you-card]";
const CONTROLS =
  "button:enabled, input:enabled, textarea:enabled, select:enabled, a[href], [tabindex='0']";
const TEXT_FIELD = "input:not([type='radio'], [type='checkbox'], [type='button']), textarea";

const typedFields = (view: Window) =>
  [...view.document.querySelectorAll<HTMLInputElement>(`${TRAY} :is(${TEXT_FIELD})`)].filter(
    (field) => field.value !== "",
  );
/** Whether something is typed in the open list. Only that there is something, never what. */
const holdsTypedText = (view: Window) => typedFields(view).length > 0;

function bringForward(place: NeedsYouPlace, view: Window) {
  view.focus();
  // A page cannot raise its own windows in the desktop app.
  if (place === "page") void window.desktopBridge?.revealWindow();
  else void window.desktopBridge?.revealThreadPopout(view.name);
  typedFields(view)[0]?.focus();
}

/** Closing the list clears what is typed in it, so it asks first. */
async function closeNeedsYou(m: MessageResolver, view: Window): Promise<boolean> {
  if (holdsTypedText(view)) {
    const close = await requestConfirmDialog(
      [
        m(msg("Close the list and clear what you typed?")),
        m(msg("You have not sent it yet. The request keeps waiting.")),
      ].join("\n"),
      { labels: { confirm: m(msg("Close and clear")), cancel: m(msg("Keep it open")) } },
      view,
    );
    if (close !== true) return false;
  }
  useNeedsYouList.getState().setOpen(false);
  return true;
}

/** The count, red only while something waits. */
export function NeedsYouButton({ place = "page" }: { readonly place?: NeedsYouPlace }) {
  const gt = useGT();
  const m = useMessages();
  const view = useOwnerWindow();
  const count = useAtomValue(needsYouCountAtom);
  const shown = useNeedsYouList((state) => state.open && state.place === place);
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={gt`See and answer what waits for you (${{ shortcut: "Ctrl+I" }})`}
      render={
        <button
          type="button"
          // oxlint-disable-next-line shadcn/no-unknown-classes -- .ge-dock-btn selector is defined in ./galaxyTheme.css
          className="ge-dock-btn shrink-0 gap-1.5"
          aria-pressed={shown}
          data-needs-you-button=""
          onClick={() => {
            if (shown) void closeNeedsYou(m, view);
            else openNeedsYou(place);
          }}
        >
          <ClipboardListIcon className="size-3.5" aria-hidden="true" />
          <span className="@max-xl:sr-only">{gt`Needs you`}</span>
          <NeedsYouCount count={count} />
        </button>
      }
    />
  );
}

function NeedsYouCount({ count }: { readonly count: number }) {
  return (
    <span
      data-needs-you-count={count}
      className={cn(
        "min-w-4 rounded-xs px-1 text-center text-xs font-bold tabular-nums",
        count > 0 ? "bg-(--alarm-50) text-white" : "text-(--ink-muted)",
      )}
    >
      {count}
    </span>
  );
}

function ClosesIn({ closesAt }: { readonly closesAt: number }) {
  const gt = useGT();
  const secondsLeft = Math.max(0, Math.ceil((closesAt - useNowSecond()) / 1_000));
  return (
    <span className="shrink-0 text-xs font-bold text-(--alarm-70) tabular-nums">
      {gt`closes in ${{ time: requestTimeLeft(secondsLeft) }}`}
    </span>
  );
}

function WaitedSince({ since }: { readonly since: number }) {
  const m = useMessages();
  const gt = useGT();
  const elapsed = formatCompactRelativeElapsed(
    Math.max(0, Date.parse(`${useNowMinute()}:00.000Z`) - since),
    m,
  );
  return (
    <span
      className="shrink-0 text-xs text-muted-foreground tabular-nums"
      aria-label={gt`waits since ${{ time: elapsed }}`}
    >
      {elapsed}
    </span>
  );
}

function ChatIcon({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const shell = useQuietThreadShell(threadRef);
  const entries = useAtomValue(sidebarProviderEntriesAtom);
  if (shell === null) return null;
  const entry = entries.get(threadRef.environmentId)?.get(shell.modelSelection.instanceId);
  if (entry === undefined) return null;
  return (
    <ProviderInstanceIcon
      driverKind={entry.driverKind}
      displayName={entry.displayName}
      accentColor={entry.accentColor}
      acpRegistryAgentId={entry.acpRegistryAgentId}
      acpRegistryIconUrl={entry.acpRegistryIconUrl}
      size="compact"
    />
  );
}

function Card({
  entry,
  title,
  helper,
  hasNext,
  onAnswering,
  onOpenChat,
}: {
  readonly entry: NeedsYouEntry;
  readonly title: string;
  readonly helper: string | null;
  readonly hasNext: boolean;
  readonly onAnswering: (key: string, answering: boolean) => void;
  readonly onOpenChat: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const headingId = useId();
  const chat = entry.type === "chat" ? entry.chat : null;
  return (
    <li>
      <article
        tabIndex={-1}
        aria-labelledby={headingId}
        data-needs-you-card={entry.key}
        data-needs-you-kind={entry.type}
        className={cn(
          "grid min-w-0 gap-2 border-b border-l-3 border-b-(--line-default) py-2.5 pr-3 pl-2.5 text-sm outline-none focus-visible:bg-(--bg-surface-2)",
          chat?.reasons.includes("limit") || chat?.reasons.includes("stop")
            ? "border-l-(--alarm-60)"
            : "border-l-(--accent-65)",
        )}
      >
        <header className="flex min-w-0 items-center gap-2">
          {chat === null ? null : <ChatIcon threadRef={chat.ref} />}
          <h3 id={headingId} className="min-w-0 flex-1 truncate font-bold" dir="auto">
            {chat === null ? (
              title
            ) : (
              <button
                type="button"
                className="block max-w-full cursor-pointer truncate text-start hover:underline focus-visible:underline focus-visible:outline-none"
                aria-description={gt`Open the chat`}
                onClick={() => onOpenChat(chat.ref)}
              >
                {title}
              </button>
            )}
          </h3>
          {entry.closesAt !== null ? (
            <ClosesIn closesAt={entry.closesAt} />
          ) : entry.since > 0 ? (
            <WaitedSince since={entry.since} />
          ) : null}
        </header>
        {helper === null ? null : (
          <p className="-mt-1 truncate text-xs text-muted-foreground" dir="auto">
            {gt`Asked by its helper: ${{ helper }}`}
          </p>
        )}
        <AnsweringContext value={(answering) => onAnswering(entry.key, answering)}>
          {chat === null ? (
            <OtherRequest
              entry={entry as Exclude<NeedsYouEntry, { type: "chat" }>}
              hasNext={hasNext}
            />
          ) : (
            <ChatRequests chat={chat} hasNext={hasNext} onOpenChat={() => onOpenChat(chat.ref)} />
          )}
        </AnsweringContext>
      </article>
    </li>
  );
}

/**
 * Where the focus goes after the user's own answer: into the next card's field, else on the card
 * itself. Never on a button, which the press that answered the card before would press too.
 */
function focusTarget(card: HTMLElement | null | undefined): HTMLElement | null {
  const first = card?.querySelector<HTMLElement>(`:is(${CONTROLS}):not(h3 *)`);
  return first?.matches(TEXT_FIELD) ? first : (card ?? null);
}

/** The focused element went away or was switched off, so the page itself has the focus. */
function focusIsLost(root: HTMLElement): boolean {
  const { activeElement, body } = root.ownerDocument;
  return activeElement === null || activeElement === body || activeElement.matches(":disabled");
}

/** What a key would type, paste or send if a field had the focus. */
const isFieldKey = (event: KeyboardEvent) =>
  event.ctrlKey || event.metaKey
    ? event.key.toLowerCase() === "v"
    : !event.altKey && (event.key.length === 1 || event.key === "Enter" || event.key === "Insert");

function NeedsYouList({
  onClose,
  onOpenChat,
}: {
  readonly onClose: () => void;
  readonly onOpenChat: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const headingId = useId();
  const otherTitle = useOtherTitle();
  const list = useRef<HTMLElement | null>(null);
  const ordered = orderNeedsYou(useAtomValue(needsYouEntriesAtom));
  // While a field is being filled in, its card keeps its place.
  const [held, setHeld] = useState<ReadonlyArray<string> | null>(null);
  const entries = held === null ? ordered : holdNeedsYouOrder(held, ordered);
  const waiting = entries.filter(isWaiting).length;
  const asked = useNeedsYouList((state) => state.asked);
  const keys = entries.map((entry) => entry.key).join("\n");
  const working = useRef<{ readonly key: string; readonly index: number } | null>(null);
  // The card the user answered last, with nothing typed since.
  const answered = useRef<string | null>(null);
  // Since when the keys do nothing, because they were on their way to a field that is gone.
  const quiet = useRef<{ since: number; readonly typing: boolean } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves keyboard focus into the list once it opens
  useEffect(() => {
    const view = list.current?.ownerDocument;
    const before = view?.activeElement as HTMLElement | null | undefined;
    (list.current?.querySelector<HTMLElement>(CARD) ?? list.current)?.focus({
      preventScroll: true,
    });
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the board can ask for a provider while the list is open, further down
  useEffect(() => {
    if (asked === null) return;
    list.current?.querySelector<HTMLElement>("[data-needs-you-kind='provider-sign-in']")?.focus();
  }, [asked]);

  /**
   * Gives the focus to a card after its field, or the card before it, went away. Only the user's
   * own answer leads on into a field. Otherwise they can still be typing, perhaps a key, and the
   * rest of it must reach no other request and no chat.
   */
  const moveFocus = (card: HTMLElement | null, ownAnswer: boolean) => {
    const root = list.current;
    if (root === null) return;
    const target = (ownAnswer ? focusTarget(card) : card) ?? root;
    const now = root.ownerDocument.defaultView?.performance.now() ?? 0;
    quiet.current = { since: now, typing: !ownAnswer };
    if (!ownAnswer) target.setAttribute(NO_CHAT_KEYS, "");
    target.focus();
  };

  const followFocus = useEffectEvent((shown: string) => {
    const left = working.current;
    const root = list.current;
    // A card that comes in or leaves moves the others under the pointer. For a moment no press
    // gets through, so none lands on a card it was not meant for.
    root
      ?.querySelector("ul")
      ?.animate([{ pointerEvents: "none" }, { pointerEvents: "none" }], SETTLE_MS);
    if (left === null || root === null || shown.split("\n").includes(left.key)) return;
    const ownAnswer = answered.current === left.key;
    working.current = null;
    setHeld(null);
    if (!focusIsLost(root)) return;
    const cards = root.querySelectorAll<HTMLElement>(CARD);
    const next = cards[Math.min(left.index, cards.length - 1)] ?? null;
    moveFocus(next, ownAnswer);
    next?.scrollIntoView({ block: "nearest" });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an answered card leaves with the focus in it, which then goes to the card that takes its place
  useLayoutEffect(() => followFocus(keys), [keys]);

  const keepFocus = useEffectEvent(() => {
    const root = list.current;
    const left = working.current;
    if (root === null || left === null || !focusIsLost(root)) return;
    const card = [...root.querySelectorAll<HTMLElement>(CARD)].find(
      (candidate) => candidate.dataset.needsYouCard === left.key,
    );
    if (card === undefined) return;
    if (answered.current === left.key) card.focus({ preventScroll: true });
    else moveFocus(card, false);
  });
  const onStrayKey = useEffectEvent((event: KeyboardEvent) => {
    const root = list.current;
    const target = event.target as Element | null;
    if (root === null || target === null || !root.contains(target) || event.key === "Escape") {
      return;
    }
    const hold = quiet.current;
    if (
      hold !== null &&
      event.timeStamp - hold.since < (hold.typing ? TYPING_PAUSE_MS : SETTLE_MS)
    ) {
      if (hold.typing) hold.since = event.timeStamp;
    } else {
      quiet.current = null;
      // On a card itself there is nothing to type into.
      if (!(target === root || target.matches(CARD)) || !isFieldKey(event)) return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  });
  const onPointerDown = useEffectEvent((event: PointerEvent) => {
    // A press shows the user has looked, and one outside the list takes the focus away for good.
    quiet.current = null;
    if (!list.current?.contains(event.target as Node)) working.current = null;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a field that goes away or is switched off drops the focus without an event, and the keys after it would reach the page
  useEffect(() => {
    const root = list.current;
    const view = root?.ownerDocument.defaultView;
    if (!root || !view) return;
    const observer = new MutationObserver(() => keepFocus());
    observer.observe(root, { childList: true, subtree: true, attributeFilter: ["disabled"] });
    const onKey = (event: KeyboardEvent) => onStrayKey(event);
    const onPress = (event: PointerEvent) => onPointerDown(event);
    view.addEventListener("keydown", onKey, true);
    view.addEventListener("pointerdown", onPress, true);
    return () => {
      observer.disconnect();
      view.removeEventListener("keydown", onKey, true);
      view.removeEventListener("pointerdown", onPress, true);
    };
  }, []);

  return (
    <section
      ref={list}
      tabIndex={-1}
      aria-labelledby={headingId}
      data-needs-you-list=""
      className="flex max-h-full min-h-0 flex-col overflow-hidden border border-(--line-strong) bg-(--bg-surface) text-(--ink-primary) shadow-lg outline-none"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        onClose();
      }}
      onFocus={(event) => {
        const card = (event.target as Element).closest(CARD);
        const key = card?.getAttribute("data-needs-you-card");
        const index = entries.findIndex((entry) => entry.key === key);
        working.current = key && index >= 0 ? { key, index } : null;
        if (index >= 0 && (event.target as Element).matches(TEXT_FIELD)) {
          setHeld(entries.map((entry) => entry.key));
        }
      }}
      onInput={() => {
        answered.current = null;
      }}
      onBlur={(event) => {
        event.target.removeAttribute(NO_CHAT_KEYS);
        if ((event.target as Element).matches(TEXT_FIELD)) setHeld(null);
        // Focus that went elsewhere stays there. A card that leaves takes it to nowhere.
        if (event.relatedTarget && !list.current?.contains(event.relatedTarget as Node)) {
          working.current = null;
        }
      }}
    >
      <header className="flex shrink-0 items-center gap-2 bg-(--th-accent) py-1 pr-1 pl-3 text-(--n-0)">
        <h2
          id={headingId}
          className="font-(family-name:--ge-font-display) text-lg font-bold tracking-wide uppercase"
        >
          {gt`Needs you`}
        </h2>
        <NeedsYouCount count={waiting} />
        <span className="sr-only" role="status">
          {gt`${plural(
            { count: waiting },
            {
              one: part`${{ count: waiting }} thing waits for you`,
              other: part`${{ count: waiting }} things wait for you`,
            },
          )}`}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          aria-label={gt`Close the list`}
          className="flex size-7 cursor-pointer items-center justify-center hover:bg-(--n-0)/15 focus-visible:ring-2 focus-visible:ring-(--n-0) focus-visible:outline-none focus-visible:ring-inset"
          onClick={onClose}
        >
          <XIcon className="size-4" aria-hidden="true" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <SignInAllRow />
        {entries.length === 0 ? (
          <p className="border-b border-(--line-default) px-3 py-4 text-sm text-muted-foreground">
            {gt`Nothing waits for you.`}
          </p>
        ) : (
          <ul>
            {entries.map((entry) => (
              <Card
                key={entry.key}
                entry={entry}
                title={
                  entry.type === "chat"
                    ? (entry.chat.parent ?? entry.chat).title.trim() || gt`Untitled chat`
                    : otherTitle(entry)
                }
                helper={
                  entry.type === "chat" && entry.chat.parent !== null
                    ? entry.chat.title.trim() || gt`Untitled chat`
                    : null
                }
                hasNext={entries.length > 1}
                onAnswering={(key, answering) => {
                  if (answering) answered.current = key;
                  else if (answered.current === key) answered.current = null;
                }}
                onOpenChat={onOpenChat}
              />
            ))}
          </ul>
        )}
        <NeedsYouNotices />
        <FinishedChats
          waiting={new Set(entries.map((entry) => entry.key))}
          onOpenChat={onOpenChat}
        />
      </div>
    </section>
  );
}

const typesInto = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("input, textarea, select, [contenteditable]") !== null;

/**
 * The list of everything that waits for the user, over the page it is mounted in. It stays mounted
 * while closed: it also keeps the board's count right and listens for its key.
 */
export function GalaxyNeedsYou({
  side,
  place = "page",
  onOpenChat,
}: {
  /** The side of the page it opens on: away from what the user looks at. */
  readonly side: "left" | "right";
  readonly place?: NeedsYouPlace;
  readonly onOpenChat: (ref: ScopedThreadRef) => void;
}): ReactNode {
  const m = useMessages();
  const view = useOwnerWindow();
  const theme = useGalaxyTheme();
  const themeStyle = buildGalaxyThemeStyle(theme);
  const popupHost = usePortalContainer() ?? view.document.body;
  const [popups, setPopups] = useState<HTMLElement | null>(null);
  const count = useAtomValue(needsYouCountAtom);
  const open = useNeedsYouList((state) => state.open && state.place === place);
  const close = () => void closeNeedsYou(m, view);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.altKey || event.shiftKey) return;
    if (event.key.toLowerCase() !== "i" || !(event.ctrlKey || event.metaKey)) return;
    if (typesInto(event.target) || isCommandPaletteOpen()) return;
    event.preventDefault();
    if (open) close();
    else openNeedsYou(place);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the list's key in the window it opens in
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    view.addEventListener("keydown", listener);
    return () => view.removeEventListener("keydown", listener);
  }, [view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the list opens in one window at a time, so each says what is typed in its own
  useEffect(
    () =>
      mountNeedsYouWindow(place, {
        holdsText: () => holdsTypedText(view),
        bringForward: () => bringForward(place, view),
      }),
    [place, view],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the board is another page, so the count goes to it by message
  useEffect(() => {
    if (place === "page") showNeedsYouCountOnBoards(count);
  }, [count, place]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- without the page nobody passes answers to the board
  useEffect(() => (place === "page" ? forgetNeedsYouBoards : undefined), [place]);

  if (!open) return null;
  return (
    <div
      data-needs-you-tray={side}
      data-ge-theme={theme.id}
      style={themeStyle}
      className={cn(
        "ge-theme-root dark pointer-events-none absolute z-50 flex max-h-full flex-col *:pointer-events-auto max-sm:inset-0",
        side === "left"
          ? "sm:top-2 sm:bottom-2 sm:left-2 sm:w-90"
          : "sm:top-11 sm:right-2 sm:bottom-2 sm:w-100",
      )}
    >
      <PortalContainerContext value={popups ?? undefined}>
        <NeedsYouList onClose={close} onOpenChat={onOpenChat} />
      </PortalContainerContext>
      {createPortal(
        <div
          ref={setPopups}
          className="ge-theme-root dark"
          style={themeStyle}
          data-needs-you-popups=""
        />,
        popupHost,
      )}
    </div>
  );
}
