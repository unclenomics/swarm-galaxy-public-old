// What a connected tool (an MCP server) asks the user for beyond a yes or no: a form to fill in, or
// a page to open. Consent questions keep their approval card.
import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import type {
  ProviderApprovalDecision,
  ProviderApprovalOption,
  ProviderUserInputAnswers,
} from "@t3tools/contracts/providerPolicy";
import { secretRequestPageUrl } from "@t3tools/contracts/secretRequest";
import {
  type ElicitationForm,
  parseElicitationForm,
} from "@t3tools/provider-acp/server/elicitationForm";

import { isMcpConsentForm } from "./CodexMcpElicitation.ts";

export interface McpToolForm {
  readonly questions: ReadonlyArray<OrchestrationV2UserInputQuestion>;
  readonly toolForm: { readonly server: string; readonly message: string };
  readonly content: ElicitationForm["content"];
}

/** What the user did with a form card. */
export interface McpFormReply {
  readonly decision?: ProviderApprovalDecision | undefined;
  readonly answers?: ProviderUserInputAnswers | undefined;
}

export type McpToolRequest =
  | { readonly type: "consent" }
  | { readonly type: "form"; readonly form: McpToolForm }
  | { readonly type: "link"; readonly url: string }
  | { readonly type: "unsupported"; readonly notice: string };

export const MCP_LINK_OPTIONS: ReadonlyArray<ProviderApprovalOption> = [
  { decision: "cancel", label: "Cancel" },
  { decision: "decline", label: "Decline" },
  { decision: "accept", label: "Continue" },
];

/** `server` is the tool's name as the user knows it. */
export function mcpToolRequest(input: {
  readonly server: string;
  readonly mode?: string | undefined;
  readonly message: string;
  readonly url?: unknown;
  readonly requestedSchema?: unknown;
}): McpToolRequest {
  const { server } = input;
  if (input.mode === "url") {
    const page = typeof input.url === "string" ? secretRequestPageUrl(input.url) : null;
    // A name before the host can pass for the host itself.
    return page === null || page.username !== "" || page.password !== ""
      ? {
          type: "unsupported",
          notice: `${server} asked to open a page, but its address isn't a web link that is safe to open. Nothing was opened.`,
        }
      : { type: "link", url: page.href };
  }
  if (isMcpConsentForm(input.requestedSchema)) return { type: "consent" };
  const message = input.message.trim() || `${server} needs some details.`;
  const form = parseElicitationForm(input.requestedSchema, message, { toolForm: true });
  return form === undefined
    ? {
        type: "unsupported",
        notice: `${server} asked for details in a form this app can't show. It was told that nothing was sent.`,
      }
    : {
        type: "form",
        form: { questions: form.questions, toolForm: { server, message }, content: form.content },
      };
}

/** MCP keeps `decline` for an explicit no; `cancel` says no choice was made. */
export function mcpFormResponse(
  form: McpToolForm,
  reply: McpFormReply,
):
  | {
      readonly action: "accept";
      readonly content: Record<string, string | number | boolean | string[]>;
    }
  | { readonly action: "decline" | "cancel" } {
  if (reply.decision === "decline") return { action: "decline" };
  if (reply.decision === "cancel" || reply.answers === undefined) return { action: "cancel" };
  const content = form.content(reply.answers);
  return content === undefined
    ? { action: "cancel" }
    : {
        action: "accept",
        content: Object.fromEntries(
          Object.entries(content).map(([id, value]) => [
            id,
            typeof value === "object" ? [...value] : value,
          ]),
        ),
      };
}
