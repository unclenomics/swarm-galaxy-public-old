interface SignInService {
  readonly host: RegExp;
  readonly path: RegExp;
}

/** Where each provider's own sign-in page is. A link to anywhere else is never opened for it. */
const SERVICES: Readonly<Record<string, SignInService>> = {
  codex: {
    host: /^auth\.openai\.com$/u,
    path: /^\/(?:oauth\/authorize|api\/accounts\/authorize|codex\/device)$/u,
  },
  claudeAgent: {
    host: /(?:^|\.)(?:claude\.ai|claude\.com|anthropic\.com)$/u,
    path: /\/oauth\/authorize$/u,
  },
  antigravity: {
    host: /^accounts\.google\.com$/u,
    path: /^\/o\/oauth2\/(?:v2\/)?auth$/u,
  },
  muse: { host: /^auth\.meta\.com$/u, path: /^\/oauth\/device\/?$/u },
};

const MAX_LENGTH = 16_384;

function isServicePage({ host, path }: SignInService, value: string): boolean {
  const url = value.length > MAX_LENGTH || /\s/u.test(value) ? null : URL.parse(value);
  return (
    url !== null &&
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.hash === "" &&
    host.test(url.hostname) &&
    path.test(url.pathname)
  );
}

/** Whether the pages of this provider's sign-in are known, so it can be done outside Settings. */
export const hasKnownSignInPage = (driver: string): boolean => Object.hasOwn(SERVICES, driver);

/** Whether `url` is the provider's own sign-in page. */
export const isProviderSignInPage = (driver: string, url: string): boolean =>
  hasKnownSignInPage(driver) && isServicePage(SERVICES[driver]!, url);

export interface LoopbackSignIn {
  readonly authorizationUrl: string;
  readonly redirectUri: string;
  readonly state: string;
}

/**
 * A known sign-in page that sends its answer to the localhost of the computer it is opened on.
 * Undefined for any other link. The answer is of no use without the provider that asked for it.
 */
export function loopbackSignIn(value: string): LoopbackSignIn | undefined {
  if (!Object.values(SERVICES).some((service) => isServicePage(service, value))) return undefined;
  const { searchParams } = new URL(value);
  const single = (key: string) => {
    const values = searchParams.getAll(key);
    return values.length === 1 ? values[0]! : "";
  };
  const redirectUri = single("redirect_uri");
  const state = single("state");
  const redirect = URL.parse(redirectUri);
  return redirect !== null &&
    redirect.protocol === "http:" &&
    /^(?:localhost|127\.0\.0\.1)$/u.test(redirect.hostname) &&
    Number(redirect.port) >= 1_024 &&
    redirect.username === "" &&
    redirect.password === "" &&
    redirect.search === "" &&
    redirect.hash === "" &&
    single("response_type") === "code" &&
    /^[\w.~-]{8,512}$/u.test(state)
    ? { authorizationUrl: value, redirectUri, state }
    : undefined;
}
