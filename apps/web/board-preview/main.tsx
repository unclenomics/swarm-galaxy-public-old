import "../test/i18n";
import { createRoot } from "react-dom/client";
import { GTProvider } from "gt-react";
import { BoardScreen } from "../src/components/galaxy/boardLink/BoardScreen";
import "./styles.css";

const snapshot = {
  tickets: [
    { id: "QA-1", name: "Check keyboard navigation", ticket_state: "open" },
    { id: "QA-2", name: "Verify offline recovery", ticket_state: "open" },
    { id: "QA-3", name: "Review the desktop layout", ticket_state: "review" },
    { id: "QA-4", name: "Test the portable build", ticket_state: "claimed" },
  ],
};
const noop = () => {};
createRoot(document.getElementById("root")!).render(
  <GTProvider>
    <BoardScreen
      title="Board preview"
      read={async () => snapshot}
      paused={false}
      onRetry={noop}
      onOpenSettings={noop}
      onSwitchToChat={noop}
      canSwitchToChat={false}
      onTicketNames={noop}
    />
  </GTProvider>,
);
