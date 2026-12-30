import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { createContext, use, useLayoutEffect, useRef } from "react";

export const ChatSlots = createContext<{
  readonly ids: readonly string[];
  readonly place: (thread: ScopedThreadRef, id: string) => void;
} | null>(null);

/** A top-layer child keeps the row hovered even above the list's scroll boundary. */
export function ChatSlotButtons({ thread }: { readonly thread: ScopedThreadRef }) {
  const slots = use(ChatSlots);
  const gt = useGT();
  const ref = useRef<HTMLDivElement>(null);
  const count = slots?.ids.length ?? 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- anchor the native popover to the hovered row
  useLayoutEffect(() => {
    const bar = ref.current;
    const row = bar?.parentElement;
    if (!count || !bar || !row) return;
    const doc = row.ownerDocument;
    const position = () => {
      const box = row.getBoundingClientRect();
      bar.style.left = `${Math.max(0, Math.min(box.right - bar.offsetWidth - 6, doc.documentElement.clientWidth - bar.offsetWidth))}px`;
      bar.style.top = `${box.top < bar.offsetHeight ? box.bottom : Math.ceil(box.top) - bar.offsetHeight}px`;
    };
    bar.showPopover();
    position();
    doc.addEventListener("scroll", position, true);
    doc.defaultView?.addEventListener("resize", position);
    return () => {
      doc.removeEventListener("scroll", position, true);
      doc.defaultView?.removeEventListener("resize", position);
      bar.hidePopover();
    };
  }, [count]);

  if (!slots || !count) return null;
  return (
    <div
      ref={ref}
      popover="manual"
      role="group"
      aria-label={gt`Chats on screen`}
      className="fixed inset-auto m-0 gap-0.5 rounded-md border border-(--line-strong) bg-(--bg-deck) p-0.5 text-(--ink-primary) shadow-md [&:popover-open]:flex"
      onKeyDown={(event) => event.stopPropagation()}
    >
      {slots.ids.map((id, index) => (
        <button
          type="button"
          key={id}
          draggable={false}
          className="size-6 cursor-pointer rounded-sm text-xs font-medium tabular-nums hover:bg-(--accent-25) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-label={gt`Open as chat ${{ number: index + 1 }}`}
          onClick={(event) => {
            event.stopPropagation();
            slots.place(thread, id);
          }}
        >
          {index + 1}
        </button>
      ))}
    </div>
  );
}
