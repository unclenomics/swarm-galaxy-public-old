import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { GalaxyAccountBadge } from "./GalaxyAccount";

const { openExternal, signIn, status } = vi.hoisted(() => ({
  openExternal: vi.fn(),
  signIn: vi.fn(),
  status: vi.fn(),
}));

vi.mock("~/localApi", () => ({ readLocalApi: () => ({ shell: { openExternal } }) }));
vi.mock("./galaxyAccountApi", () => ({
  detectAccountDevicePlatform: () =>
    window.innerWidth === 1280 ? "steam-deck" : "windows-desktop",
  readLastAccountSiteUrl: () => "https://studio.test",
  fetchGalaxyAccountStatus: status,
  submitGalaxyAccountSignIn: signIn,
  submitGalaxyAccountSignOut: async () => ({ signedIn: false }),
}));

it.each([
  [1280, 800],
  [1920, 1080],
])("opens the workspace and handles removal at %ix%i", async (width, height) => {
  vi.stubGlobal("desktopBridge", {});
  try {
    await page.viewport(width, height);
    const workspaceUrl = "https://workspace.studio.test/_private/open#synthetic";
    status.mockResolvedValue({ signedIn: false });
    signIn.mockResolvedValue({
      ok: true,
      status: {
        signedIn: true,
        workspaceUrl,
        account: { name: "Pilot", siteUrl: "https://studio.test" },
        device: { name: "Steam Deck" },
      },
    });
    await using screen = await render(<GalaxyAccountBadge />);
    await screen.getByRole("button", { name: "Sign in to your account" }).click();
    await page.getByLabelText("Email address").fill("pilot@example.test");
    await page.getByLabelText("Passphrase").fill("synthetic test passphrase");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect.poll(() => openExternal.mock.calls).toEqual([[workspaceUrl]]);
    expect(signIn).toHaveBeenCalledWith(
      expect.objectContaining({ deviceName: width === 1280 ? "Steam Deck" : "Windows Desktop" }),
    );
    status.mockResolvedValue({ signedIn: false, reason: "device_removed" });
    window.dispatchEvent(new Event("focus"));
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("This device was removed from your account. Sign in again.");
    await expect.element(page.getByLabelText("Passphrase")).toHaveValue("");
  } finally {
    vi.unstubAllGlobals();
  }
});
