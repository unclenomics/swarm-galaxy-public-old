import { useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import type { ReactNode } from "react";

import { isElectron } from "../../env";
import { useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";

/**
 * One of T3's own pages, such as Pull requests, over Swarm Galaxy. The board and the open chats
 * stay as they are underneath, and Back returns to them.
 */
export function GalaxyPageOver({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  const goBack = useNavigateToMainApp();
  return (
    <div
      className="absolute inset-0 z-50 flex min-h-0 min-w-0 flex-col bg-background"
      data-galaxy-page-over=""
    >
      <WorkspacePageHeader
        electron={isElectron}
        className="h-10! min-h-10! max-h-10! border-b border-border bg-card px-2!"
      >
        <Button size="sm" variant="ghost" onClick={() => void goBack()} data-galaxy-page-back="">
          <ArrowLeftIcon />
          {gt`Back to Swarm Galaxy`}
        </Button>
      </WorkspacePageHeader>
      {/* The pages size themselves to the window, and this one starts below the bar. */}
      <div className="relative flex min-h-0 min-w-0 flex-1 *:data-[slot=sidebar-inset]:h-full!">
        {children}
      </div>
    </div>
  );
}
