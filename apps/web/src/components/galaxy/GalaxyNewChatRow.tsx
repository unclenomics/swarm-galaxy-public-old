import type { ComponentProps, ReactNode } from "react";
import { createContext } from "react";

import { cn } from "../../lib/utils";
import { ComposerControl } from "../chat/ComposerControl";

/** Where the composer puts the row of chosen models, which only it knows. Null outside a new chat. */
export const NewChatModelSlotContext = createContext<{
  readonly element: HTMLElement | null;
  /** One message can go to several models only where each can have its own copy of the code. */
  readonly offersSeveral: boolean;
} | null>(null);

/** One choice of a new chat: its name, and what is chosen beside it. */
export function NewChatRow({
  label,
  name,
  children,
}: {
  readonly label: ReactNode;
  /** Names the row in tests and to assistive tools. */
  readonly name: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={name}
      data-new-chat-row={name}
      className="grid min-w-0 grid-cols-[4.25rem_minmax(0,1fr)] items-start gap-x-2 text-sm sm:text-xs @xl/new-chat:grid-cols-[6rem_minmax(0,1fr)]"
    >
      <span className="flex h-7 items-center text-muted-foreground sm:h-6">{label}</span>
      {/* T3's own pickers sit here too; each gets the outline of the chips beside it. */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 [&_[data-composer-context-control]]:border-border [&_[data-composer-context-control]]:ms-0">
        {children}
      </div>
    </div>
  );
}

/** One thing to pick in a row. `pressed` marks the one chosen; left out, the chip is an action. */
export function NewChatChip({
  pressed,
  className,
  ...props
}: Omit<ComponentProps<typeof ComposerControl>, "size"> & {
  readonly pressed?: boolean | undefined;
}) {
  return (
    <ComposerControl
      size="xs"
      aria-pressed={pressed}
      className={cn(
        "min-w-0 max-w-full shrink justify-start border-border aria-pressed:border-ring",
        pressed === undefined && "border-dashed",
        className,
      )}
      {...props}
    />
  );
}

export function NewChatNote({ children }: { readonly children: ReactNode }) {
  return <p className="min-w-0 text-muted-foreground text-xs">{children}</p>;
}
