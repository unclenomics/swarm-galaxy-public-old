import { registerFeatures, type BoardFeature } from "@t3tools/contracts/galaxy/board";
import type { BoardSnapshot } from "@t3tools/contracts/galaxy/boardLink";
import { useId, useRef, useState, type ComponentType, type ReactNode } from "react";

export interface PanelProps {
  readonly snapshot: BoardSnapshot;
  readonly notify: (message: string) => void;
}
export interface Panel extends BoardFeature {
  readonly View: ComponentType<PanelProps>;
}

const modules = import.meta.glob<Panel>("./*/panel.tsx", { eager: true, import: "default" });
const panels = registerFeatures<Panel>([
  { id: "tickets", title: "Tickets", order: 0, View: () => null },
  ...Object.values(modules),
]);
const memoryKey = "galaxy.board.section";
function initialPanel() {
  try {
    const saved = sessionStorage.getItem(memoryKey);
    return Math.max(
      0,
      panels.findIndex((panel) => panel.id === saved),
    );
  } catch {
    return 0;
  }
}

export function BoardShell({
  snapshot,
  children,
}: {
  readonly snapshot: BoardSnapshot;
  readonly children: ReactNode;
}) {
  const [selected, setSelected] = useState(initialPanel);
  const [notice, notify] = useState("");
  const prefix = useId();
  const nav = useRef<HTMLDivElement>(null);
  const current = panels[selected]!;
  function activate(index: number) {
    setSelected(index);
    notify("");
    nav.current?.querySelectorAll("button")[index]?.focus();
    try {
      sessionStorage.setItem(memoryKey, panels[index]!.id);
    } catch {
      // Storage is optional in restricted profiles.
    }
  }
  return (
    <>
      <div
        role="tablist"
        aria-label="Board sections"
        ref={nav}
        className="flex shrink-0 gap-1 overflow-x-auto border-b"
      >
        {panels.map((panel, index) => (
          <button
            key={panel.id}
            id={prefix + panel.id}
            role="tab"
            type="button"
            aria-selected={selected === index}
            aria-controls={prefix + "-view-" + panel.id}
            tabIndex={selected === index ? 0 : -1}
            className="min-h-11 shrink-0 border-b-2 border-transparent px-4 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-selected:border-foreground aria-selected:text-foreground"
            onClick={() => activate(index)}
            onKeyDown={(event) => {
              const next = new Map([
                ["ArrowRight", index + 1],
                ["ArrowLeft", index - 1],
                ["Home", 0],
                ["End", panels.length - 1],
              ]).get(event.key);
              if (next === undefined) return;
              event.preventDefault();
              activate((next + panels.length) % panels.length);
            }}
          >
            {panel.title}
          </button>
        ))}
      </div>
      <div aria-live="polite" className="rounded-md bg-muted px-3 py-2 text-sm empty:hidden">
        {notice}
      </div>
      {panels.map((panel, index) => (
        <div
          key={panel.id}
          role="tabpanel"
          id={prefix + "-view-" + panel.id}
          aria-labelledby={prefix + panel.id}
          hidden={index !== selected}
          tabIndex={0}
          className="flex flex-col gap-4 focus-visible:outline-2 focus-visible:outline-ring"
        >
          {index === selected &&
            (current.id === "tickets" ? (
              children
            ) : (
              <current.View snapshot={snapshot} notify={notify} />
            ))}
        </div>
      ))}
    </>
  );
}
