// Everything a test's logs and traces hold, as text to search. A leak test is only as good as what
// it looks at, so this follows every object to its end instead of printing it.
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as Tracer from "effect/Tracer";

/** Far past any log entry; reaching it means the search went into something that is not one. */
const MAX_VALUES = 2_000_000;

/** Every string, number and byte array reachable from `root`, keys and error causes included. */
export function deepText(root: unknown): string {
  const seen = new Set<object>();
  const found: string[] = [];
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value !== "object" || value === null) {
      if (typeof value !== "function") found.push(String(value));
      continue;
    }
    if (seen.has(value)) continue;
    seen.add(value);
    if (seen.size > MAX_VALUES) throw new Error("There is too much here to search");
    if (value instanceof Uint8Array) {
      found.push(new TextDecoder().decode(value));
    } else if (value instanceof Map || value instanceof Set) {
      for (const entry of value.entries()) pending.push(...entry);
    }
    // An error keeps its message, stack and cause where enumeration does not find them.
    for (const key of Reflect.ownKeys(value)) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (value instanceof Uint8Array && typeof key === "string" && /^\d+$/.test(key)) continue;
      pending.push(typeof key === "symbol" ? key.description : key);
      if (property !== undefined && "value" in property) pending.push(property.value);
    }
  }
  return found.join("\n");
}

/** Collects what is logged and traced under `layer` and `withTracer`, to search when it is over. */
export const makeRecorder = () => {
  const logs: unknown[] = [];
  const spans: Tracer.NativeSpan[] = [];
  return {
    layer: Logger.layer([
      Logger.make(({ message, cause, fiber }) => {
        logs.push({
          message,
          cause,
          annotations: fiber.getRef(References.CurrentLogAnnotations),
          spans: fiber.getRef(References.CurrentLogSpans),
        });
      }),
    ]) satisfies Layer.Layer<never>,
    withTracer: Effect.withTracer(
      Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      }),
    ),
    count: () => ({ logs: logs.length, spans: spans.length }),
    text: () =>
      deepText([
        logs,
        spans.map(({ name, attributes, events, links, status }) => ({
          name,
          attributes,
          events,
          links: links.map((link) => link.attributes),
          // A trace records that a span succeeded, never with what.
          failure:
            status._tag === "Ended" && Exit.isFailure(status.exit) ? status.exit.cause : undefined,
        })),
      ]),
  };
};
