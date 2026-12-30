import { T, useGT } from "gt-react";
import { LogOutIcon, UserCheckIcon, UserIcon, XIcon } from "lucide-react";
import { type FormEvent, useEffect, useEffectEvent, useId, useState } from "react";
import { createPortal } from "react-dom";
import { readLocalApi } from "~/localApi";

import {
  detectAccountDevicePlatform,
  fetchGalaxyAccountStatus,
  readLastAccountSiteUrl,
  submitGalaxyAccountSignIn,
  submitGalaxyAccountSignOut,
  type GalaxyAccountStatus,
} from "./galaxyAccountApi";
import "./galaxyAccount.css";

const ACCOUNT_POLL_MS = 30_000;

export function GalaxyAccountBadge() {
  const gt = useGT();
  const [status, setStatus] = useState<GalaxyAccountStatus>({ signedIn: false });
  const [open, setOpen] = useState(false);
  const [siteUrl, setSiteUrl] = useState(() => readLastAccountSiteUrl());
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [deviceName, setDeviceName] = useState(() => {
    switch (detectAccountDevicePlatform()) {
      case "steam-deck":
        return gt`Steam Deck`;
      case "windows-desktop":
        return gt`Windows Desktop`;
      case "mac-desktop":
        return gt`Mac Desktop`;
      case "linux-desktop":
        return gt`Linux Desktop`;
      case "desktop":
        return gt`Swarm Galaxy Desktop`;
      default:
        return gt`Swarm Galaxy Web`;
    }
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const titleId = useId();

  function applyStatus(next: GalaxyAccountStatus | null) {
    if (!next) return;
    if (!next.signedIn && status.signedIn && status.account.serverUrl === window.location.origin) {
      window.location.replace(status.account.siteUrl);
      return;
    }
    setStatus(next);
    if (!next.signedIn && next.reason === "device_removed") {
      if (next.lastSiteUrl) {
        setSiteUrl((prev) => prev || next.lastSiteUrl || "");
      }
      setError(next.message ?? gt`This device was removed from your account. Sign in again.`);
      setOpen(true);
    } else if (next.signedIn) {
      setSiteUrl(next.account.siteUrl);
    }
  }

  const pollStatus = useEffectEvent(() => {
    void fetchGalaxyAccountStatus()
      .then((next) => applyStatus(next))
      .catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the hosting account status on mount, window focus, and interval so remote device revocation prompts sign-in
  useEffect(() => {
    pollStatus();
    const onFocus = () => pollStatus();
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => pollStatus(), ACCOUNT_POLL_MS);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, []);

  const hostedSite =
    status.signedIn && status.account.serverUrl === window.location.origin
      ? status.account.siteUrl
      : null;
  useEffect(() => {
    if (!hostedSite) return;
    const controller = new AbortController();
    const watch = async () => {
      while (!controller.signal.aborted) {
        const response = await fetch("/api/galaxy/account/watch", {
          signal: controller.signal,
          cache: "no-store",
        });
        if (response.status === 401 || response.status === 403) {
          window.location.replace(hostedSite);
        }
        if (response.status !== 204) return;
      }
    };
    // The regular account poll remains available if the connection drops.
    void watch().catch(() => undefined);
    return () => controller.abort();
  }, [hostedSite]);

  async function handleSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const result = await submitGalaxyAccountSignIn({
      siteUrl,
      email,
      password,
      deviceName,
    }).catch(() => ({ ok: false as const, error: gt`Could not reach the website. Try again.` }));
    setBusy(false);
    if (!result.ok) {
      setError(
        result.error ?? gt`Sign-in failed. Check your website address, email and passphrase.`,
      );
      return;
    }
    setPassword("");
    const workspace = result.status.workspaceUrl;
    if (!workspace) {
      setError(gt`The website did not provide a workspace. Try signing in again.`);
      return;
    }
    if (window.desktopBridge) {
      const api = readLocalApi();
      try {
        if (!api) throw new Error();
        await api.shell.openExternal(workspace);
      } catch {
        await submitGalaxyAccountSignOut().catch(() => undefined);
        setError(gt`Could not open your workspace. Try signing in again.`);
        return;
      }
    } else {
      window.location.assign(workspace);
    }
    setStatus(result.status);
    setOpen(false);
  }

  async function handleSignOut() {
    setBusy(true);
    setError("");
    try {
      const next = await submitGalaxyAccountSignOut();
      if (status.signedIn && status.account.serverUrl === window.location.origin) {
        window.location.replace(status.account.siteUrl);
      }
      setStatus(next);
    } catch {
      setError(gt`Could not sign out. Check your connection and try again.`);
    } finally {
      setBusy(false);
    }
  }

  const removed = !status.signedIn && status.reason === "device_removed";
  const label = status.signedIn ? status.account.name : removed ? gt`Sign in again` : gt`Sign in`;

  return (
    <>
      <button
        type="button"
        className="shrink-0"
        data-galaxy-account-badge=""
        data-signed-in={status.signedIn ? "true" : "false"}
        data-removed={removed ? "true" : "false"}
        aria-label={
          status.signedIn
            ? gt`Account: ${{ account: status.account.name }}`
            : gt`Sign in to your account`
        }
        onClick={() => {
          setOpen(true);
          pollStatus();
        }}
      >
        <span data-galaxy-account-dot="" aria-hidden="true" />
        {status.signedIn ? (
          <UserCheckIcon size={13} aria-hidden="true" />
        ) : (
          <UserIcon size={13} aria-hidden="true" />
        )}
        <span data-galaxy-account-label="">{label}</span>
      </button>

      {open &&
        createPortal(
          <div
            data-galaxy-account-backdrop=""
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setOpen(false);
            }}
          >
            <section
              data-galaxy-account-panel=""
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
            >
              <header data-galaxy-account-head="">
                <h2 id={titleId}>
                  {status.signedIn ? (
                    <UserCheckIcon size={16} aria-hidden="true" />
                  ) : (
                    <UserIcon size={16} aria-hidden="true" />
                  )}
                  {status.signedIn ? <T>Swarm Galaxy account</T> : <T>Sign in to Swarm Galaxy</T>}
                </h2>
                <button
                  type="button"
                  data-galaxy-account-secondary=""
                  aria-label={gt`Close account dialog`}
                  onClick={() => setOpen(false)}
                >
                  <XIcon size={14} aria-hidden="true" />
                </button>
              </header>

              {status.signedIn ? (
                <div data-galaxy-account-body="">
                  <p>
                    {status.offline ? (
                      <T>
                        Signed in with the same account used on your Swarm Galaxy website. Offline
                        check: showing cached session.
                      </T>
                    ) : (
                      <T>Signed in with the same account used on your Swarm Galaxy website.</T>
                    )}
                  </p>
                  {error && <div role="alert">{error}</div>}
                  <dl data-galaxy-account-meta="">
                    <div data-galaxy-account-meta-row="">
                      <dt>
                        <T>Account</T>
                      </dt>
                      <dd data-galaxy-account-name="">{status.account.name}</dd>
                    </div>
                    <div data-galaxy-account-meta-row="">
                      <dt>
                        <T>Device</T>
                      </dt>
                      <dd>{status.device.name}</dd>
                    </div>
                    <div data-galaxy-account-meta-row="">
                      <dt>
                        <T>Website</T>
                      </dt>
                      <dd>{status.account.siteUrl}</dd>
                    </div>
                  </dl>
                  <span data-galaxy-account-note="">
                    <T>Remove this device from My server to sign it out remotely.</T>
                  </span>
                  <div data-galaxy-account-actions="">
                    <button
                      type="button"
                      data-galaxy-account-secondary=""
                      onClick={() => setOpen(false)}
                    >
                      <T>Close</T>
                    </button>
                    <button
                      type="button"
                      data-galaxy-account-primary=""
                      disabled={busy}
                      onClick={() => void handleSignOut()}
                    >
                      <LogOutIcon size={13} className="mr-1.5 inline" aria-hidden="true" />
                      {busy ? <T>Signing out...</T> : <T>Sign out</T>}
                    </button>
                  </div>
                </div>
              ) : (
                <form data-galaxy-account-body="" onSubmit={(e) => void handleSignIn(e)}>
                  <p>
                    <T>
                      Sign in with the same account you created on the private Swarm Galaxy website.
                    </T>
                  </p>
                  {error ? (
                    <div data-galaxy-account-alert="" role="alert">
                      {error}
                    </div>
                  ) : null}
                  <label data-galaxy-account-field="">
                    <span>
                      <T>Website address</T>
                    </span>
                    <input
                      type="url"
                      required
                      placeholder="https://studio.test:8443"
                      value={siteUrl}
                      disabled={busy}
                      onChange={(e) => setSiteUrl(e.currentTarget.value)}
                    />
                  </label>
                  <label data-galaxy-account-field="">
                    <span>
                      <T>Email address</T>
                    </span>
                    <input
                      type="email"
                      required
                      autoComplete="username"
                      placeholder="person@example.test"
                      value={email}
                      disabled={busy}
                      onChange={(e) => setEmail(e.currentTarget.value)}
                    />
                  </label>
                  <label data-galaxy-account-field="">
                    <span>
                      <T>Passphrase</T>
                    </span>
                    <input
                      type="password"
                      required
                      minLength={12}
                      autoComplete="current-password"
                      value={password}
                      disabled={busy}
                      onChange={(e) => setPassword(e.currentTarget.value)}
                    />
                  </label>
                  <label data-galaxy-account-field="">
                    <span>
                      <T>Device name</T>
                    </span>
                    <input
                      type="text"
                      maxLength={64}
                      placeholder={gt`Desktop PC`}
                      value={deviceName}
                      disabled={busy}
                      onChange={(e) => setDeviceName(e.currentTarget.value)}
                    />
                  </label>
                  <span data-galaxy-account-note="">
                    <T>Sign in to open your private workspace on this device.</T>
                  </span>
                  <div data-galaxy-account-actions="">
                    <button
                      type="button"
                      data-galaxy-account-secondary=""
                      disabled={busy}
                      onClick={() => setOpen(false)}
                    >
                      <T>Cancel</T>
                    </button>
                    <button type="submit" data-galaxy-account-primary="" disabled={busy}>
                      {busy ? <T>Signing in...</T> : <T>Sign in</T>}
                    </button>
                  </div>
                </form>
              )}
            </section>
          </div>,
          document.body,
        )}
    </>
  );
}
