import { T, useGT } from "gt-react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CloudIcon,
  FlaskConicalIcon,
  GlobeIcon,
  PlugIcon,
  VideoIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useState } from "react";
import { createPortal } from "react-dom";

import {
  connectedGalaxyProviders,
  EMPTY_GALAXY_PROVIDERS,
  fetchGalaxyProvidersSnapshot,
  needsAttentionGalaxyProviders,
  type GalaxyProviderItem,
  type GalaxyProvidersSnapshot,
} from "./galaxyProvidersApi";
import "./galaxyProviders.css";

const PROVIDERS_POLL_MS = 2_000;

function ProviderLogo({ icon }: { readonly icon: string }) {
  switch (icon) {
    case "practice":
      return <FlaskConicalIcon size={15} aria-hidden="true" />;
    case "aws":
    case "cloud":
      return <CloudIcon size={15} aria-hidden="true" />;
    case "video":
    case "youtube":
    case "tiktok":
      return <VideoIcon size={15} aria-hidden="true" />;
    default:
      return <GlobeIcon size={15} aria-hidden="true" />;
  }
}

function ProviderStatusPill({ item }: { readonly item: GalaxyProviderItem }) {
  const gt = useGT();
  const label =
    item.statusLabel ||
    (item.status === "connected"
      ? gt`Connected`
      : item.status === "needs_attention"
        ? gt`Needs attention`
        : gt`Not connected`);
  return (
    <span data-galaxy-provider-status={item.status}>
      {item.status === "connected" ? (
        <CheckCircle2Icon size={12} aria-hidden="true" />
      ) : item.status === "needs_attention" ? (
        <AlertTriangleIcon size={12} aria-hidden="true" />
      ) : null}
      {label}
    </span>
  );
}

export function GalaxyProvidersBadge() {
  const gt = useGT();
  const [snapshot, setSnapshot] = useState<GalaxyProvidersSnapshot>(EMPTY_GALAXY_PROVIDERS);
  const [open, setOpen] = useState(false);
  const titleId = useId();

  const pollProviders = useEffectEvent(() => {
    void fetchGalaxyProvidersSnapshot()
      .then((next) => {
        if (next) {
          setSnapshot(next);
        }
      })
      .catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the local galaxy server's synced provider list every 2s and on focus so website connect/disconnect changes appear live without restarting
  useEffect(() => {
    pollProviders();
    const onFocus = () => pollProviders();
    const onVisibility = () => {
      if (document.visibilityState === "visible") pollProviders();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    const timer = window.setInterval(() => pollProviders(), PROVIDERS_POLL_MS);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(timer);
    };
  }, []);

  const connected = connectedGalaxyProviders(snapshot);
  const attention = needsAttentionGalaxyProviders(snapshot);

  const badgeLabel =
    connected.length === 1
      ? connected[0]!.name
      : connected.length > 1
        ? gt`${{ count: connected.length }} providers`
        : attention.length > 0
          ? gt`Providers · attention`
          : gt`Providers`;

  return (
    <>
      <button
        type="button"
        className="shrink-0"
        data-galaxy-providers-badge=""
        data-connected-count={String(connected.length)}
        data-has-connected={connected.length > 0 ? "true" : "false"}
        data-has-attention={attention.length > 0 ? "true" : "false"}
        aria-label={
          connected.length > 0
            ? gt`Connected providers: ${{ list: connected.map((p) => p.name).join(", ") }}`
            : gt`Connected providers`
        }
        onClick={() => {
          setOpen(true);
          pollProviders();
        }}
      >
        <span data-galaxy-providers-dot="" aria-hidden="true" />
        <PlugIcon size={13} aria-hidden="true" />
        <span data-galaxy-providers-label="">{badgeLabel}</span>
      </button>

      {open &&
        createPortal(
          <div
            data-galaxy-providers-backdrop=""
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setOpen(false);
            }}
          >
            <section
              data-galaxy-providers-panel=""
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
            >
              <header data-galaxy-providers-head="">
                <h2 id={titleId}>
                  <PlugIcon size={15} aria-hidden="true" />
                  <T>Connected providers</T>
                </h2>
                <button
                  type="button"
                  data-galaxy-providers-close=""
                  aria-label={gt`Close`}
                  onClick={() => setOpen(false)}
                >
                  <XIcon size={15} aria-hidden="true" />
                </button>
              </header>

              <div data-galaxy-providers-body="">
                <p data-galaxy-providers-note="">
                  <T>
                    Managed on the website and synced automatically through your galaxy server. No
                    keys or secrets are stored in this app.
                  </T>
                </p>

                {connected.length > 0 ? (
                  <ul data-galaxy-providers-list="" data-galaxy-connected-list="">
                    {connected.map((item) => (
                      <li
                        key={item.id}
                        data-galaxy-provider-row=""
                        data-provider-id={item.id}
                        data-provider-status={item.status}
                      >
                        <div data-galaxy-provider-main="">
                          <span data-galaxy-provider-icon="">
                            <ProviderLogo icon={item.icon} />
                          </span>
                          <div data-galaxy-provider-text="">
                            <span data-galaxy-provider-name="">{item.name}</span>
                            {item.detail ? (
                              <span data-galaxy-provider-detail="">{item.detail}</span>
                            ) : null}
                          </div>
                        </div>
                        <ProviderStatusPill item={item} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p data-galaxy-providers-empty="">
                    <T>
                      No providers connected yet. Connect a provider on the website to see it here.
                    </T>
                  </p>
                )}

                {attention.length > 0 ? (
                  <ul data-galaxy-providers-list="" data-galaxy-attention-list="">
                    {attention.map((item) => (
                      <li
                        key={item.id}
                        data-galaxy-provider-row=""
                        data-provider-id={item.id}
                        data-provider-status={item.status}
                      >
                        <div data-galaxy-provider-main="">
                          <span data-galaxy-provider-icon="">
                            <ProviderLogo icon={item.icon} />
                          </span>
                          <div data-galaxy-provider-text="">
                            <span data-galaxy-provider-name="">{item.name}</span>
                            {item.detail ? (
                              <span data-galaxy-provider-detail="">{item.detail}</span>
                            ) : null}
                          </div>
                        </div>
                        <ProviderStatusPill item={item} />
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </section>
          </div>,
          document.body,
        )}
    </>
  );
}
