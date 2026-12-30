import type { ScopedThreadRef } from "@t3tools/contracts/environment";

export const browserTabPrefix = "#browser-tab-";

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
