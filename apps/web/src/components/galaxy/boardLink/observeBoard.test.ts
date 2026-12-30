import { expect, it, vi } from "vite-plus/test";
import { observeBoard } from "./observeBoard";

it("clears stale data, retries once after loss and cancels pending work", async () => {
  vi.useFakeTimers();
  try {
    const publish = vi.fn();
    const read = vi
      .fn()
      .mockResolvedValueOnce({ tickets: [] })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ tickets: [{ id: "QA-1" }] });
    const stop = observeBoard(read, publish);
    await vi.advanceTimersByTimeAsync(9000);
    expect(publish.mock.calls).toEqual([
      [{ tickets: [] }],
      [null],
      [{ tickets: [{ id: "QA-1" }] }],
    ]);
    stop();
    await vi.advanceTimersByTimeAsync(30000);
    expect(read).toHaveBeenCalledTimes(3);
    const cancel = observeBoard(read, publish);
    cancel();
    await vi.advanceTimersByTimeAsync(30000);
    expect(publish).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
