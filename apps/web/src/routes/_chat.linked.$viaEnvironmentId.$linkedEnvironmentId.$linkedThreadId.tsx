import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { LinkedThreadPage } from "../components/chat/LinkedThreadPage";
import { rememberLinkedChat } from "../components/galaxy/galaxyLinkedChats";
import { chatsOpenInGalaxy } from "../components/galaxy/useChatsInGalaxy";
import { buildThreadRouteParams } from "../threadRoutes";

const isEnvironmentId = Schema.is(EnvironmentId);
const isThreadId = Schema.is(ThreadId);

// A thread on a linked environment this client is not connected to, read through `viaEnvironmentId`.
// Its params are not named `environmentId` and `threadId`: those mean a thread this client can open.
export const Route = createFileRoute(
  "/_chat/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
)({
  // `connect` pairs this client with the thread's environment without being asked: a moved thread
  // is the user's own, so it should take messages as soon as it can.
  validateSearch: (search: Record<string, unknown>): { readonly connect?: true } =>
    search.connect === true ? { connect: true } : {},
  beforeLoad: ({ params, search }) => {
    if (
      !isEnvironmentId(params.viaEnvironmentId) ||
      !isEnvironmentId(params.linkedEnvironmentId) ||
      !isThreadId(params.linkedThreadId)
    ) {
      throw notFound();
    }
    if (!chatsOpenInGalaxy()) return;
    // Swarm Galaxy reads it in a pane, at the address the chat has once this app is connected.
    const threadRef = rememberLinkedChat({
      viaEnvironmentId: params.viaEnvironmentId,
      environmentId: params.linkedEnvironmentId,
      threadId: params.linkedThreadId,
      connect: search.connect === true,
    });
    throw redirect({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      replace: true,
    });
  },
  component: function LinkedThreadRoute() {
    const params = Route.useParams();
    const { connect } = Route.useSearch();
    return (
      <LinkedThreadPage
        viaEnvironmentId={EnvironmentId.make(params.viaEnvironmentId)}
        environmentId={EnvironmentId.make(params.linkedEnvironmentId)}
        threadId={ThreadId.make(params.linkedThreadId)}
        autoConnect={connect === true}
      />
    );
  },
});
