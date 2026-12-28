import { useAtomValue } from "@effect/atom-react";
import {
  linkRequestInitialMachine,
  offersLinkedEnvironments,
  type LinkRequestItem,
} from "@t3tools/client-runtime/link-request";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthMcpClientAccess,
  type AuthPairingCredentialResult,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react";
import { ArrowRightIcon, CheckIcon, LinkIcon, LockKeyholeIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useCloudLinkState } from "../../cloud/cloudLinkState";
import { environmentCatalog } from "../../connection/catalog";
import { authEnvironment } from "../../state/auth";
import { desktopNetworkAccessStateAtom } from "../../state/desktopNetworkAccess";
import { useEnvironment } from "../../state/environments";
import { peerLinkEnvironment, useLinkableMachines } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { accessConfig } from "../auth/ConnectAgentSurface";
import {
  activeAddresses,
  identifyWorker,
  pairingError,
  pairingOrigin,
  pairingOrigins,
  sendsInClear,
  stalePort,
  type PairTarget,
} from "./pairingAddress";
import "./galaxyPairing.css";

const quiet = { reportFailure: false, reportDefect: false };
type Props = { sourceId: EnvironmentId; request?: LinkRequestItem };

function Access({
  value,
  onChange,
}: {
  value: AuthMcpClientAccess;
  onChange: (a: AuthMcpClientAccess) => void;
}) {
  const m = useMessages();
  return (
    <label>
      Worker access
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as AuthMcpClientAccess)}
      >
        {AuthMcpClientAccess.literals.map((level) => (
          <option key={level} value={level}>
            {m(accessConfig[level].label)}
          </option>
        ))}
      </select>
      <small>{m(accessConfig[value].description)}</small>
    </label>
  );
}

function ClearAddressNote() {
  return (
    <small>
      This address is not encrypted. Use it only on a network you trust, or use Tailscale instead.
    </small>
  );
}

/** Inline in the actual Chat dock, below its window controls. Leave the app's
 * receiving approval dialog free to open above it, even in the same client. */
export function GalaxyPairButton({ sourceId, request }: Props) {
  const [dock, setDock] = useState<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const title = useId();
  useEffect(() => {
    if (!dock) return;
    const body = dock.querySelector<HTMLElement>(".ge-dock-body");
    if (body) body.inert = true;
    const trigger = button.current;
    return () => {
      if (body) body.inert = false;
      trigger?.focus({ preventScroll: true });
    };
  }, [dock]);
  return (
    <>
      <button
        type="button"
        ref={button}
        title="Pair a device"
        aria-label="Pair a device"
        aria-expanded={!!dock}
        className={request ? "ge-pair-action" : "ge-dock-btn ge-pair-open"}
        onClick={(e) => {
          const host = e.currentTarget.closest<HTMLElement>("[data-galaxy-chat-dock]");
          if (!host?.querySelector("[data-galaxy-pair]")) setDock(host);
          else host.querySelector<HTMLElement>("[data-galaxy-pair]")?.focus();
        }}
      >
        <LinkIcon aria-hidden size={15} />
        <span>{request ? "Review pairing" : "Pair"}</span>
      </button>
      {dock &&
        createPortal(
          <PairPanel
            key={sourceId}
            sourceId={sourceId}
            {...(request ? { request } : {})}
            title={title}
            close={() => setDock(null)}
          />,
          dock,
        )}
    </>
  );
}

/** The conversation still owns the request and its one-time reply. */
export function GalaxyLinkPrompt({ sourceId, request }: Required<Props>) {
  const answer = useAtomCommand(peerLinkEnvironment.answerRequest, quiet);
  const allowed = useAtomValue(peerLinkEnvironment.answerRequest.permissionAtom(sourceId));
  const once = useRef(false);
  const [status, setStatus] = useState("");
  const [declining, setDeclining] = useState(false);
  async function decline() {
    if (once.current || !allowed) return;
    once.current = true;
    setDeclining(true);
    setStatus("Declining…");
    const result = await answer({
      environmentId: sourceId,
      input: {
        threadId: request.threadId,
        turnItemId: request.id,
        answer: { type: "decline" },
      },
    });
    if (result._tag === "Failure") {
      once.current = false;
      setDeclining(false);
      setStatus("Could not confirm. Check this request and retry.");
    } else setStatus("Declined");
  }
  return (
    <section className="ge-pair-request">
      <strong>Pair a device</strong>
      {request.reason && <p dir="auto">{request.reason}</p>}
      {request.url && (
        <p>{pairingOrigin(request.url) ?? "Check the address on the other device."}</p>
      )}
      {allowed ? (
        <div>
          <button type="button" disabled={declining} onClick={() => void decline()}>
            Decline
          </button>
          {!declining && <GalaxyPairButton sourceId={sourceId} request={request} />}
        </div>
      ) : (
        <p>Use a connection that can manage access.</p>
      )}
      <span role="status">{status}</span>
    </section>
  );
}

function PairPanel({
  sourceId,
  request,
  title,
  close,
}: Props & { title: string; close: () => void }) {
  const source = useEnvironment(sourceId);
  const cloud = useCloudLinkState(sourceId);
  const desktop = useEnvironmentQuery(
    source?.entry.target._tag === "PrimaryConnectionTarget" && window.desktopBridge
      ? desktopNetworkAccessStateAtom
      : null,
  );
  const own = activeAddresses(source, cloud.data, desktop.data?.advertisedEndpoints);
  const refresh = () => {
    cloud.refresh();
    desktop.refresh();
  };
  const writable = useEnvironmentScope(sourceId, AuthAccessWriteScope);
  const connected = source?.connection.phase === "connected";
  const retry = useAtomCommand(environmentCatalog.retryNow, quiet);
  const [receive, setReceive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    root.current?.focus();
  }, []);
  const name = source?.label || "This chat";
  return (
    <section
      data-galaxy-pair=""
      aria-labelledby={title}
      tabIndex={-1}
      ref={root}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" && !busy) close();
      }}
      onPaste={(e) => e.stopPropagation()}
    >
      <header>
        <h2 id={title}>
          <LinkIcon size={16} aria-hidden />
          Pair a device
        </h2>
        <button type="button" disabled={busy} onClick={close}>
          {status ? "Done" : "Cancel"}
        </button>
      </header>
      <div className="ge-pair-scroll">
        {!connected ? (
          <div role="alert">
            <p>{name} is offline. Reconnect to start again. No code will be resent.</p>
            <button type="button" onClick={() => void retry(sourceId)}>
              Reconnect
            </button>
          </div>
        ) : !writable || !offersLinkedEnvironments(source?.serverConfig) ? (
          <p role="alert">
            This session cannot manage links on {name}. Check Sharing &amp; access.
          </p>
        ) : status ? (
          <div className="ge-pair-success" role="status">
            <CheckIcon size={22} aria-hidden />
            {status}
          </div>
        ) : (
          <>
            {!request && (
              <nav aria-label="Pairing direction">
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={!receive}
                  onClick={() => setReceive(false)}
                >
                  Send work
                </button>
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={receive}
                  onClick={() => setReceive(true)}
                >
                  Run work here
                </button>
              </nav>
            )}
            {receive ? (
              <Receive
                key={own.urls[0] ?? sourceId}
                sourceId={sourceId}
                name={name}
                address={own.urls[0] ?? null}
                port={own.localPort}
                setBusy={setBusy}
                refresh={refresh}
              />
            ) : (
              <Send
                key={sourceId}
                sourceId={sourceId}
                {...(request ? { request } : {})}
                name={name}
                busy={busy}
                setBusy={setBusy}
                finish={setStatus}
              />
            )}
          </>
        )}
      </div>
    </section>
  );
}

type Busy = { setBusy: (value: boolean) => void };
function Receive({
  sourceId,
  name,
  address,
  port,
  setBusy,
  refresh,
}: Busy & {
  sourceId: EnvironmentId;
  name: string;
  address: string | null;
  port: string | undefined;
  refresh: () => void;
}) {
  const env = useEnvironment(sourceId);
  const create = useAtomCommand(authEnvironment.createPairingCredential, quiet);
  const revoke = useAtomCommand(authEnvironment.revokePairingLink, quiet);
  const [access, setAccess] = useState<AuthMcpClientAccess>("approval-required");
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(false);
  const [issuedId, setIssuedId] = useState<string | null>(null);
  const ready = issuedId !== null;
  const canRead = useEnvironmentScope(sourceId, AuthAccessReadScope);
  const changes = useEnvironmentQuery(
    ready && canRead
      ? authEnvironment.accessChanges({ environmentId: sourceId, input: null })
      : null,
  );
  const seen = useRef<string | null>(null);
  const grant = useRef<AuthPairingCredentialResult | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const mounted = useRef(false);
  const [loading, setLoading] = useState(false);
  const supported = env?.serverConfig?.environment.capabilities.peerLinkPairingCodes === true;
  function clear() {
    const old = grant.current;
    grant.current = null;
    if (field.current) field.current.value = "";
    if (old) void revoke({ environmentId: sourceId, input: { id: old.id } });
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clear();
      setBusy(false);
    };
  }, [sourceId, address, setBusy]);
  // A grant is consumed before the separate incoming approval is presented.
  // Never infer approval from its disappearance or from a stale first snapshot.
  useEffect(() => {
    if (!issuedId || changes.data?.type !== "snapshot") return;
    if (changes.data.payload.pairingLinks.some((link) => link.id === issuedId)) {
      seen.current = issuedId;
    } else if (seen.current === issuedId) {
      grant.current = null;
      setVisible(false);
      setIssuedId(null);
      setError("This code is no longer active. Check the pairing result on the other device.");
    }
  }, [changes.data, issuedId]);
  useEffect(() => {
    if (!visible) return;
    const timeout = window.setTimeout(() => setVisible(false), 15000);
    return () => window.clearTimeout(timeout);
  }, [visible]);
  useEffect(() => {
    if (!ready || !grant.current || !field.current) return;
    field.current.value = grant.current.credential;
    const hide = () => setVisible(false);
    window.addEventListener("blur", hide);
    const timer = window.setTimeout(
      () => {
        clear();
        hide();
        setIssuedId(null);
        setError("Code expired. Create a new one.");
      },
      Math.max(0, grant.current.expiresAt.epochMilliseconds - Date.now()),
    );
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("blur", hide);
    };
  }, [ready]);
  async function issue() {
    if (pending.current || !supported || !address) return;
    pending.current = true;
    setError("");
    setLoading(true);
    setBusy(true);
    try {
      const result = await create({
        environmentId: sourceId,
        input: {
          label: "Galaxy Chat",
          purpose: "peer-link",
          access,
        },
      });
      if (result._tag === "Failure") {
        setError("Could not create a code. Check Sharing & access.");
        return;
      }
      grant.current = result.value;
      if (
        !mounted.current ||
        result.value.purpose !== "peer-link" ||
        result.value.access !== access
      ) {
        clear();
        setError("Update both devices to use a one-time link.");
        return;
      }
      setIssuedId(result.value.id);
    } catch {
      clear();
      setError("Could not create a code. Check Sharing & access.");
    } finally {
      pending.current = false;
      if (mounted.current) {
        setLoading(false);
        setBusy(false);
      }
    }
  }
  return (
    <>
      <div className="ge-pair-route">
        <span>
          Runs work<strong>{name}</strong>
        </span>
        {port && (
          <span>
            Local port<strong>{port}</strong>
          </span>
        )}
      </div>
      <p>
        On the other device, open Chat → Pair → Send work. Use this address and the same access.
      </p>
      {address ? (
        <>
          <output>{address}</output>
          {sendsInClear(address) && <ClearAddressNote />}
        </>
      ) : (
        <p role="alert">
          No address other devices can use yet. Check network access, Connect or Tailscale in
          Sharing &amp; access.
        </p>
      )}
      {!ready && (
        <button type="button" onClick={refresh} disabled={loading}>
          <RefreshCwIcon size={13} aria-hidden />
          Refresh address
        </button>
      )}
      <fieldset disabled={loading || ready}>
        <Access value={access} onChange={setAccess} />
      </fieldset>
      {!supported ? (
        <p role="alert">Update this worker to create a pairing code.</p>
      ) : ready ? (
        <>
          <label>
            One-time code
            <input
              readOnly
              ref={field}
              autoComplete="off"
              type={visible ? "text" : "password"}
              onCopy={(e) => e.preventDefault()}
              onCut={(e) => e.preventDefault()}
              onDragStart={(e) => e.preventDefault()}
            />
          </label>
          <div className="ge-pair-actions">
            <button type="button" onClick={() => setVisible(!visible)}>
              {visible ? "Hide code" : "Show privately"}
            </button>
            <button
              type="button"
              onClick={() => {
                clear();
                setVisible(false);
                setIssuedId(null);
              }}
            >
              Discard code
            </button>
          </div>
          <small>
            Keep this open until the other device connects. Approve only the request you started.
          </small>
        </>
      ) : (
        <button
          type="button"
          className="ge-pair-action"
          disabled={!address || loading}
          onClick={() => void issue()}
        >
          <LockKeyholeIcon size={14} aria-hidden />
          Create private code
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function Send({
  sourceId,
  name,
  request,
  busy,
  setBusy,
  finish,
}: Props &
  Busy & {
    name: string;
    busy: boolean;
    finish: (status: string) => void;
  }) {
  const m = useMessages();
  const machines = useLinkableMachines(sourceId, true);
  const links = useEnvironmentQuery(
    peerLinkEnvironment.list({ environmentId: sourceId, input: {} }),
  );
  const pair = useAtomCommand(peerLinkEnvironment.link, quiet);
  const answer = useAtomCommand(peerLinkEnvironment.answerRequest, quiet);
  const retry = useAtomCommand(environmentCatalog.retryNow, quiet);
  const [chosen, choose] = useState<EnvironmentId | null | undefined>();
  const proposed = pairingOrigin(request?.url ?? "");
  const suggested = request ? linkRequestInitialMachine(request, machines) : null;
  const selected =
    chosen !== undefined
      ? chosen
      : (suggested ??
        (proposed
          ? machines.find((x) => x.urls.some((u) => pairingOrigin(u) === proposed))?.environmentId
          : machines.length === 1
            ? machines[0]?.environmentId
            : null) ??
        null);
  const device = machines.find((x) => x.environmentId === selected);
  const env = useEnvironment(selected);
  const cloud = useCloudLinkState(device?.connected ? selected : null);
  const [typed, setTyped] = useState<string | null>(proposed);
  const local = useEnvironmentQuery(
    env?.entry.target._tag === "PrimaryConnectionTarget" && window.desktopBridge
      ? desktopNetworkAccessStateAtom
      : null,
  );
  const live = activeAddresses(env, cloud.data, local.data?.advertisedEndpoints);
  const preferred = live.urls[0] ?? pairingOrigins(device?.urls ?? [])[0] ?? "";
  const address = typed ?? preferred;
  const url = pairingOrigin(address);
  const replacement = url ? stalePort(url, live.urls) : null;
  const [checked, setChecked] = useState<PairTarget | null>(null);
  const [access, setAccess] = useState<AuthMcpClientAccess>(
    request?.requestedAccess ?? "approval-required",
  );
  const [error, setError] = useState("");
  const [activity, setActivity] = useState("");
  const [hasCode, setHasCode] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const candidate =
    checked && checked.url === url && (!selected || checked.environmentId === selected)
      ? checked
      : null;
  const target =
    !url || replacement
      ? null
      : (candidate ??
        (device && device.connected && live.urls.includes(url)
          ? { environmentId: device.environmentId, label: device.label, url }
          : null));
  const existing = links.data?.links.find(
    (l) => l.environmentId === (target?.environmentId ?? selected),
  );
  const worker = target?.label || device?.label || "Choose worker";
  const routeKey = JSON.stringify([sourceId, selected, target?.environmentId, url, access]);
  const locked = !!request?.environmentId;
  const requestName = request?.hint?.trim();
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (activity || error) notice.current?.scrollIntoView({ block: "nearest" });
  }, [activity, error]);
  const [linked, setLinked] = useState<PairTarget | null>(null);

  useEffect(
    () => () => {
      active.current?.abort();
      setBusy(false);
    },
    [setBusy],
  );
  useEffect(() => {
    setHasCode(false);
  }, [routeKey]);
  function clear() {
    if (field.current) field.current.value = "";
    setHasCode(false);
    setError("");
    setChecked(null);
  }
  function changeAddress(value: string | null) {
    clear();
    setTyped(value);
  }
  function end() {
    active.current = null;
    setBusy(false);
    setActivity("");
  }
  function begin(message: string) {
    const control = new AbortController();
    active.current = control;
    setBusy(true);
    setActivity(message);
    setError("");
    return control.signal;
  }

  async function check() {
    if (!url || active.current || replacement) return;
    clear();
    const signal = begin("Checking the worker’s identity…");
    try {
      const found = await identifyWorker(url, signal);
      if (signal.aborted) return;
      if (found.environmentId === sourceId) {
        setError("That is this chat’s own device. Choose another worker.");
      } else if (selected && found.environmentId !== selected) {
        setError("A different device answered. Check the worker address. No code was sent.");
      } else if (found.label.length === 0) {
        setError("The worker did not provide a device name. Check the address.");
      } else if (
        links.data?.links.some(
          (link) =>
            link.environmentId === found.environmentId &&
            link.status !== "expired" &&
            !link.urls.includes(url),
        )
      ) {
        setError(
          "This worker has a link at another address. Verify the saved device in Environments first.",
        );
      } else if (!selected && machines.some((x) => x.environmentId === found.environmentId)) {
        setError("This device is already saved. Select it by name and check its address.");
      } else {
        setChecked({ ...found, url });
      }
    } catch {
      if (!signal.aborted)
        setError("No answer. Copy the current address from Pair → Run work here on the worker.");
    } finally {
      if (!signal.aborted) end();
    }
  }

  // Link first. A refusal leaves the worker's request open for a fresh code.
  // The conversation receives only the resulting link ID, never a credential.
  async function report(id: EnvironmentId) {
    if (!request || active.current) return;
    const signal = begin("Telling the worker which link to use…");
    try {
      const result = await answer(
        {
          environmentId: sourceId,
          input: {
            threadId: request.threadId,
            turnItemId: request.id,
            answer: { type: "use-existing", environmentId: id },
          },
        },
        { signal },
      );
      if (signal.aborted) return;
      if (result._tag === "Success") finish("Link sent to the worker.");
      else setError("Link saved. Check the request before retrying the reply.");
    } finally {
      if (!signal.aborted) end();
    }
  }

  async function submit() {
    const input = field.current;
    if (!target || !input?.value.trim() || active.current || !hasCode) return;
    if (
      existing &&
      existing.status !== "expired" &&
      !existing.urls.includes(target.url) &&
      !live.urls.includes(target.url)
    ) {
      clear();
      setError("Verify the saved address in Environments before replacing this link.");
      return;
    }
    const signal = begin("Waiting for " + target.label + ". Approve on that device if asked.");
    const pairingCode = input.value.trim();
    input.value = "";
    setHasCode(false);
    try {
      const result = await pair(
        {
          environmentId: sourceId,
          input: {
            url: target.url,
            expectedEnvironmentId: target.environmentId,
            expectedLabel: target.label,
            pairingCode,
            access,
          },
        },
        { signal },
      );
      if (signal.aborted) return;
      if (result._tag === "Failure") {
        setError(pairingError(squashAtomCommandFailure(result)));
        return;
      }
      const saved = result.value;
      if (
        saved.environmentId !== target.environmentId ||
        saved.access !== access ||
        !saved.urls.includes(target.url)
      ) {
        setError("Unexpected link result. Verify the device and access in Environments.");
        return;
      }
      if (request) setLinked(target);
      else
        finish(
          name +
            " linked to " +
            saved.label +
            ". " +
            m(accessConfig[saved.access].label) +
            " · " +
            target.url +
            (access === "read-only"
              ? ". Reading only."
              : ". New work can run on " + saved.label + "."),
        );
    } catch {
      if (!signal.aborted) setError(pairingError(null));
    } finally {
      if (!signal.aborted) end();
    }
  }
  if (linked)
    return (
      <>
        <p role="status">
          {name} linked to {linked.label} · {m(accessConfig[access].label)}
        </p>
        <button
          type="button"
          className="ge-pair-action"
          disabled={busy}
          onClick={() => void report(linked.environmentId)}
        >
          Use link for this request
        </button>
        {error && <p role="alert">{error}</p>}
      </>
    );
  return (
    <>
      <div className="ge-pair-route">
        <span>
          Chat on<strong>{name}</strong>
        </span>
        <ArrowRightIcon size={16} aria-hidden />
        <span>
          {access === "read-only" ? "Read from" : "Runs work"}
          <strong>{worker}</strong>
        </span>
      </div>
      {requestName && (
        <small>
          Requested device · <bdi>{requestName}</bdi>
        </small>
      )}
      <fieldset disabled={busy}>
        <label>
          Worker device
          <select
            value={selected ?? ""}
            disabled={locked}
            onChange={(event) => {
              choose(
                machines.find((x) => x.environmentId === event.target.value)?.environmentId ?? null,
              );
              changeAddress(null);
            }}
          >
            {machines.map((x) => (
              <option key={x.environmentId} value={x.environmentId}>
                {x.label}
              </option>
            ))}
            {locked && !device && <option value={selected ?? ""}>Requested worker</option>}
            {!locked && <option value="">Another device…</option>}
          </select>
        </label>
        {existing && (
          <div className="ge-pair-existing">
            <p>
              Saved link · {existing.status} · {m(accessConfig[existing.access].label)}
            </p>
            {existing.status === "reachable" && request ? (
              <button type="button" onClick={() => void report(existing.environmentId)}>
                Use saved link
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  clear();
                  links.refresh();
                  cloud.refresh();
                }}
              >
                Check again
              </button>
            )}
          </div>
        )}
        {device?.saved?.enabled && !device.connected && (
          <button
            type="button"
            onClick={() => {
              clear();
              void retry(device.environmentId);
            }}
          >
            Reconnect {device.label}
          </button>
        )}
        <label>
          Worker address
          <input
            type="url"
            spellCheck={false}
            autoComplete="off"
            value={address}
            placeholder="https://…"
            onChange={(event) => changeAddress(event.target.value)}
          />
        </label>
        {replacement ? (
          <p role="alert">
            Old port. {worker} now reports {replacement}.
          </p>
        ) : address && !url ? (
          <p role="alert">
            Use an HTTPS address, a Tailscale name (.ts.net) or an IP address on your local network.
            Leave out codes, paths and sign-in links.
          </p>
        ) : url && sendsInClear(url) ? (
          <ClearAddressNote />
        ) : null}
        {preferred && address !== preferred && (
          <button type="button" onClick={() => changeAddress(null)}>
            Use {live.urls.length ? "current" : "saved"} address
          </button>
        )}
        {!target && !replacement && (
          <>
            <small>On the worker, open Chat → Pair → Run work here.</small>
            <button type="button" disabled={!url} onClick={() => void check()}>
              Check address
            </button>
          </>
        )}
        {target && (
          <>
            <Access
              value={access}
              onChange={(next) => {
                if (field.current) field.current.value = "";
                setHasCode(false);
                setError("");
                setAccess(next);
              }}
            />
            <label>
              <span>
                <LockKeyholeIcon size={13} aria-hidden />
                Private pairing code
              </span>
              <input
                key={routeKey}
                type="password"
                ref={field}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={256}
                data-1p-ignore=""
                data-lpignore="true"
                onChange={(e) => setHasCode(!!e.target.value.trim())}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void submit();
                  }
                }}
              />
              <small>From {worker} → Pair → Run work here. Never sent as a message.</small>
            </label>
            <button
              type="button"
              className="ge-pair-action"
              disabled={!hasCode}
              onClick={() => void submit()}
            >
              {existing ? "Replace link" : "Request pairing"}
              <ArrowRightIcon size={14} aria-hidden />
            </button>
          </>
        )}
      </fieldset>
      {activity && (
        <p ref={notice} role="status">
          {activity}
        </p>
      )}
      {error && (
        <p ref={notice} role="alert">
          {error}
        </p>
      )}
      {busy && (
        <button
          type="button"
          onClick={() => {
            active.current?.abort();
            end();
            clear();
            links.refresh();
            setError(
              "Stopped waiting. Decline any pending request on the worker. Check Environments before retrying.",
            );
          }}
        >
          Stop waiting
        </button>
      )}
    </>
  );
}
