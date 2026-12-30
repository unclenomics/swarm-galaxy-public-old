import type { Panel } from "../BoardShell";

export default {
  id: "overview",
  title: "Overview",
  order: 1,
  View({ snapshot }) {
    const byState = new Map<string, number>();
    for (const ticket of snapshot.tickets) {
      byState.set(ticket.ticket_state, (byState.get(ticket.ticket_state) ?? 0) + 1);
    }
    return (
      <section className="max-w-2xl">
        <h2 className="mb-3 text-base font-semibold">Tickets by status</h2>
        {byState.size === 0 && <p>No tickets yet</p>}
        <dl className="divide-y rounded-lg border">
          {Array.from(byState, ([state, count]) => (
            <div key={state} className="flex items-center justify-between gap-4 p-3">
              <dt className="break-words capitalize">{state}</dt>
              <dd className="font-mono text-lg tabular-nums">{count}</dd>
            </div>
          ))}
        </dl>
      </section>
    );
  },
} satisfies Panel;
