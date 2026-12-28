import { describe, expect, it } from "vite-plus/test";

import { hasKnownSignInPage, isProviderSignInPage, loopbackSignIn } from "./providerSignInPages.ts";

const state = "s".repeat(43);
const codex = (redirect = "http://127.0.0.1:1455/auth/callback", extra = "") =>
  `https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_x&redirect_uri=${encodeURIComponent(redirect)}&state=${state}${extra}`;

describe("isProviderSignInPage", () => {
  it.each([
    ["codex", codex()],
    ["codex", "https://auth.openai.com/codex/device"],
    ["claudeAgent", "https://claude.ai/oauth/authorize?code=true"],
    ["claudeAgent", "https://claude.com/cai/oauth/authorize?code=true"],
    ["claudeAgent", "https://platform.claude.com/oauth/authorize?code=true"],
    ["antigravity", "https://accounts.google.com/o/oauth2/auth?state=1"],
    ["muse", "https://auth.meta.com/oauth/device/?code=ABCD-1234"],
  ])("knows the page of %s: %s", (driver, url) => {
    expect(isProviderSignInPage(driver, url)).toBe(true);
  });

  it.each([
    ["codex", "https://auth.openai.com.example.com/oauth/authorize"],
    ["codex", "http://auth.openai.com/oauth/authorize"],
    ["codex", "https://user@auth.openai.com/oauth/authorize"],
    ["codex", "https://auth.openai.com:8443/oauth/authorize"],
    ["codex", "https://auth.openai.com/logout"],
    ["claudeAgent", "https://notclaude.ai/oauth/authorize"],
    ["claudeAgent", codex()],
    ["muse", "https://example.com/oauth/device/?code=ABCD-1234"],
    ["cursor", "https://cursor.com/login"],
    ["toString", "https://example.com"],
    ["codex", "javascript:alert(1)"],
  ])("refuses for %s: %s", (driver, url) => {
    expect(isProviderSignInPage(driver, url)).toBe(false);
  });

  it("only knows the services it lists", () => {
    expect(hasKnownSignInPage("codex")).toBe(true);
    expect(hasKnownSignInPage("constructor")).toBe(false);
  });
});

describe("loopbackSignIn", () => {
  it("reads where the answer goes", () => {
    expect(loopbackSignIn(codex())).toEqual({
      authorizationUrl: codex(),
      redirectUri: "http://127.0.0.1:1455/auth/callback",
      state,
    });
    expect(loopbackSignIn(codex("http://localhost:1455/auth/callback"))?.redirectUri).toBe(
      "http://localhost:1455/auth/callback",
    );
  });

  it.each([
    codex("https://example.com/auth/callback"),
    codex("http://192.168.1.2:1455/auth/callback"),
    codex("http://127.0.0.1:80/auth/callback"),
    codex("http://127.0.0.1/auth/callback"),
    codex("http://127.0.0.1:1455/auth/callback?next=x"),
    codex(undefined, "&state=another-state-value"),
    codex().replace("auth.openai.com", "example.com"),
    "https://auth.openai.com/codex/device",
    "not a link",
  ])("refuses %s", (url) => {
    expect(loopbackSignIn(url)).toBeUndefined();
  });
});
