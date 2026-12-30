import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { browserTabPrefix, type PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { parseScopedThreadKey } from "../environment/index.ts";

export { browserTabPrefix };

export function findBrowserTab(
  href: string,
  environmentId: string,
  active: Readonly<
    Record<
      string,
      {
        readonly sessions: Readonly<Record<string, PreviewSessionSnapshot>>;
        readonly serverEpoch: string | null;
      }
    >
  >,
): BrowserTabTarget | null {
  if (!href.startsWith(browserTabPrefix)) return null;
  let match: BrowserTabTarget | null = null;
  for (const [key, state] of Object.entries(active)) {
    const ref = parseScopedThreadKey(key);
    if (ref?.environmentId !== environmentId) continue;
    for (const session of Object.values(state.sessions)) {
      if (session.tabLink !== href || session.threadId !== ref.threadId) continue;
      if (match) return null;
      match = {
        ref,
        tabId: session.tabId,
        profileId: session.profileId,
        serverEpoch: state.serverEpoch,
      };
    }
  }
  return match;
}

export interface BrowserTabTarget {
  readonly ref: ScopedThreadRef;
  readonly tabId: string;
  readonly profileId: string | undefined;
  readonly serverEpoch: string | null;
}

// Only the client that copied the link can resolve it. Neither a URL nor a session id leaves it.
export function createBrowserTabLinks(
  token: () => string,
  live: (target: BrowserTabTarget) => boolean,
) {
  const links = new Map<string, BrowserTabTarget>();
  return {
    link(target: BrowserTabTarget) {
      for (const [href, entry] of links) {
        if (!live(entry)) links.delete(href);
        else if (
          entry.ref.environmentId === target.ref.environmentId &&
          entry.ref.threadId === target.ref.threadId &&
          entry.tabId === target.tabId &&
          entry.serverEpoch === target.serverEpoch &&
          entry.profileId === target.profileId
        )
          return href;
      }
      const href = browserTabPrefix + token();
      links.set(href, target);
      return href;
    },
    resolve(href: string, environmentId: string | null | undefined) {
      const target = links.get(href);
      return target && target.ref.environmentId === environmentId && live(target) ? target : null;
    },
  };
}
