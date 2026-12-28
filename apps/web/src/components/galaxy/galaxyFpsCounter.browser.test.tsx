import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { GalaxyFpsCounter } from "./GalaxyFpsCounter";

it("samples and cancels frames in the window displaying the FPS readout", async () => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  using _frame = { [Symbol.dispose]: () => frame.remove() };
  const owner = frame.contentWindow!;
  using requestFrame = vi.spyOn(owner, "requestAnimationFrame").mockReturnValue(123);
  using cancelFrame = vi.spyOn(owner, "cancelAnimationFrame").mockImplementation(() => {});
  await using screen = await render(
    <OwnerWindowContext value={owner}>
      <GalaxyFpsCounter />
    </OwnerWindowContext>,
  );

  expect(requestFrame).toHaveBeenCalledOnce();
  await screen.rerender(
    <OwnerWindowContext value={owner}>
      <GalaxyFpsCounter paused />
    </OwnerWindowContext>,
  );
  expect(cancelFrame).toHaveBeenCalledWith(123);
});
