import {
  isLocalLoopbackHost,
  isTailnetHost,
  isWildcardHost,
} from "@t3tools/shared/hostClassification";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import type { EnvironmentPresentation } from "../../state/environments";

/** An RFC 1918 address. URL parsing has already normalised every numeric host to four octets. */
const isLanAddress = (host: string) =>
  /^(?:10\.\d+|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$/u.test(host);

/** Whether a code sent to this origin crosses the network unencrypted. */
export const sendsInClear = (origin: string) => {
  const { protocol, hostname } = new URL(origin);
  return protocol === "http:" && !isTailnetHost(hostname);
};

/** Accept only a server origin. Never turn a pairing URL, credentials or a pasted code into a request. */
export function pairingOrigin(raw: string): string | null {
  const value = raw.trim();
  if (!/^https?:\/\/[^\\/?#@\s]+\/?$/iu.test(value)) return null;
  const url = URL.parse(value);
  if (
    !url ||
    url.username ||
    url.password ||
    url.port === "0" ||
    isLocalLoopbackHost(url.hostname) ||
    isWildcardHost(url.hostname) ||
    url.hostname.endsWith(".localhost") ||
    url.hostname.startsWith("[::ffff:")
  )
    return null;
  // The linking server applies the same rule in PeerLinks.ts.
  if (sendsInClear(url.origin) && !isLanAddress(url.hostname)) return null;
  return url.origin;
}

/** The addresses a link can use. The first is the one offered, so a LAN address leads only when
 * nothing encrypted is known. */
export function pairingOrigins(addresses: readonly (string | null)[]): string[] {
  const origins = [
    ...new Set(addresses.flatMap((address) => (address && pairingOrigin(address)) || [])),
  ];
  return [...origins.filter((url) => !sendsInClear(url)), ...origins.filter(sendsInClear)];
}

export function activeAddresses(
  device: EnvironmentPresentation | null,
  tunnel: {
    tunnelHostname?: string | null | undefined;
    reachability?: { status: string } | null | undefined;
  } | null,
  advertised: readonly { httpBaseUrl: string; status: string }[] = [],
) {
  const live = device?.connection.phase === "connected" ? device : null;
  const direct = live?.serverConfig?.directEndpoints?.map((e) => e.httpBaseUrl) ?? [];
  const hostname = tunnel?.tunnelHostname;
  const relay =
    live && hostname && tunnel.reachability?.status !== "unreachable"
      ? "https://" + hostname
      : null;
  const available = live
    ? advertised.filter((e) => e.status === "available").map((e) => e.httpBaseUrl)
    : [];
  const localPort = [...direct, ...available]
    .map((address) => URL.parse(address)?.port)
    .find(Boolean);
  return { localPort, urls: pairingOrigins([relay, ...direct, ...available]) };
}

export function stalePort(url: string, current: readonly string[]) {
  const old = new URL(url);
  if (current.includes(url)) return null;
  return (
    current.find((candidate) => {
      const live = new URL(candidate);
      return live.hostname === old.hostname && live.port !== old.port;
    }) ?? null
  );
}

/** Only for a typed origin. No credentials, redirects or saved grants are involved.
 * The linking server checks the same ID independently before sending a code. */
export async function identifyWorker(url: string, signal: AbortSignal) {
  if (pairingOrigin(url) !== url) throw Error("Invalid address");
  const response = await fetch(url + "/.well-known/t3/environment", {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
  });
  if (!response.ok) throw Error("No answer");
  const worker = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor)(await response.json());
  return {
    environmentId: worker.environmentId,
    label: worker.label.replace(/[\p{Cc}\p{Cf}]/gu, "").trim(),
  };
}

export type PairTarget = { environmentId: EnvironmentId; label: string; url: string };

export function pairingError(cause: unknown) {
  // Errors can contain complete request bodies. No strings from failures reach the UI or logs.
  const failure = cause as { reason?: unknown; answeredAs?: unknown } | undefined;
  if (failure?.answeredAs !== undefined)
    return "A different device answered. Check the address on the worker.";
  switch (failure?.reason) {
    case "expired":
    case "pairing_rejected":
      return "Code expired, declined or already used. Create a new code on the worker with the same access and try again.";
    case "unreachable":
    case "not_a_t3_environment":
      return "No answer at this address. Check the worker’s current address and port, then try again.";
    case "disabled":
      return "This device does not allow pairing.";
    case "self":
      return "Choose a different device to run the work.";
    case "incompatible":
      return "Check that both devices have the latest Swarm Galaxy app.";
    default:
      return "Could not confirm the link. Check Environments before trying again.";
  }
}
