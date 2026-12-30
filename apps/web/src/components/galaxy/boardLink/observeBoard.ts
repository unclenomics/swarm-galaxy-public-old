import type { BoardSnapshot } from "@t3tools/contracts/galaxy/boardLink";

// Schedule after each response so a slow authority cannot accumulate pending requests.
export function observeBoard(
  read: (signal: AbortSignal) => Promise<BoardSnapshot>,
  publish: (snapshot: BoardSnapshot | null) => void,
) {
  const lifetime = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let delay = 3000;
  async function poll() {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]);
    const result = await read(signal).catch(() => null);
    if (lifetime.signal.aborted) return;
    publish(result);
    delay = result ? 3000 : Math.min(delay * 2, 30000);
    timer = setTimeout(poll, delay);
  }
  void poll();
  return () => {
    lifetime.abort();
    clearTimeout(timer);
  };
}
