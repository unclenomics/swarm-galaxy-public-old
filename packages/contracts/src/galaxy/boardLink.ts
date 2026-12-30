import * as Schema from "effect/Schema";

export const BoardSnapshot = Schema.Struct({
  tickets: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      ticket_state: Schema.String,
    }),
  ),
});

export type BoardSnapshot = typeof BoardSnapshot.Type;
export const decodeBoard = Schema.decodeUnknownSync(BoardSnapshot);
