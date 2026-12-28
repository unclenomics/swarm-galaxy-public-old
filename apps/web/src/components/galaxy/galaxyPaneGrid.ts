import * as Schema from "effect/Schema";

/** The most chats on screen at once in one window. */
export const GALAXY_PANE_LIMIT = 6;

/** Narrower or shorter than this, a chat cannot be read. */
const MIN_PANE_WIDTH_PX = 380;
const MIN_PANE_HEIGHT_PX = 300;

/** Columns for `count` chats in the space, or null when they do not fit. */
export function paneColumns(count: number, width: number, height: number): number | null {
  let best: { readonly columns: number; readonly score: number } | null = null;
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const paneWidth = width / columns;
    const paneHeight = height / rows;
    if (count > 1 && (paneWidth < MIN_PANE_WIDTH_PX || paneHeight < MIN_PANE_HEIGHT_PX)) continue;
    // A square-ish pane reads best, and an uneven last row looks unfinished.
    const uneven = count % columns === 0 ? 0 : 0.4;
    const score = Math.abs(Math.log(paneWidth / paneHeight)) + uneven;
    if (best === null || score < best.score) best = { columns, score };
  }
  return best?.columns ?? null;
}

export function paneCapacity(width: number, height: number): number {
  for (let count = GALAXY_PANE_LIMIT; count > 1; count--) {
    if (paneColumns(count, width, height) !== null) return count;
  }
  return 1;
}

/** How the room is divided. The numbers of each list add up to 1. */
export const PaneShares = Schema.Struct({
  rows: Schema.Array(Schema.Finite),
  /** The chats of each row, from the left. */
  columns: Schema.Array(Schema.Array(Schema.Finite)),
});
export type PaneShares = typeof PaneShares.Type;

/** Chats keep their own division for every shape they are laid out in. */
export const shapeKey = (count: number, columns: number) => `${count}x${columns}`;

const equal = (count: number): ReadonlyArray<number> =>
  Array.from({ length: count }, () => 1 / count);

/** Every row is full but the last, whose chats share the whole width. */
function rowLengths(count: number, columns: number): ReadonlyArray<number> {
  const rows = Math.ceil(count / columns);
  return Array.from({ length: rows }, (_, row) => Math.min(columns, count - row * columns));
}

export const equalShares = (count: number, columns: number): PaneShares => {
  const lengths = rowLengths(count, columns);
  return { rows: equal(lengths.length), columns: lengths.map(equal) };
};

/** Gives each at least `min` and shares out the rest as before. Equal parts where that is too much. */
function atLeast(shares: ReadonlyArray<number>, min: number): ReadonlyArray<number> {
  const spare = 1 - min * shares.length;
  const extra = shares.map((share) => Math.max(0, share - min));
  const total = extra.reduce((sum, share) => sum + share, 0);
  if (spare <= 0 || total <= 0) return equal(shares.length);
  return extra.map((share) => min + (share * spare) / total);
}

const isShares = (shares: ReadonlyArray<number> | undefined, count: number) =>
  shares?.length === count && shares.every((share) => share > 0);

/** The division to draw: the saved one, as far as every chat stays readable in this space. */
export function fitShares(
  saved: PaneShares | undefined,
  count: number,
  columns: number,
  width: number,
  height: number,
): PaneShares {
  const lengths = rowLengths(count, columns);
  const usable =
    isShares(saved?.rows, lengths.length) &&
    lengths.every((length, row) => isShares(saved?.columns[row], length));
  if (saved === undefined || !usable) return equalShares(count, columns);
  return {
    rows: atLeast(saved.rows, MIN_PANE_HEIGHT_PX / height),
    columns: saved.columns.map((row) => atLeast(row, MIN_PANE_WIDTH_PX / width)),
  };
}

/** The line after a row, or the line after a chat within a row. */
export interface PaneLine {
  readonly row: number;
  /** Null for the line under the row. */
  readonly column: number | null;
}

const moveShare = (shares: ReadonlyArray<number>, index: number, by: number, min: number) => {
  const before = shares[index]!;
  const after = shares[index + 1]!;
  const least = Math.min(min, before, after);
  const moved = Math.max(least - before, Math.min(after - least, by));
  return shares.with(index, before + moved).with(index + 1, after - moved);
};

/** Moves a line by a part of the whole width or height. */
export function moveLine(
  shares: PaneShares,
  line: PaneLine,
  by: number,
  width: number,
  height: number,
): PaneShares {
  const { row, column } = line;
  return column === null
    ? { ...shares, rows: moveShare(shares.rows, row, by, MIN_PANE_HEIGHT_PX / height) }
    : {
        ...shares,
        columns: shares.columns.with(
          row,
          moveShare(shares.columns[row]!, column, by, MIN_PANE_WIDTH_PX / width),
        ),
      };
}

/** Puts the two chats, or the two rows, beside a line back to the same size. */
export function evenLine(shares: PaneShares, line: PaneLine): PaneShares {
  const list = line.column === null ? shares.rows : shares.columns[line.row]!;
  const index = line.column ?? line.row;
  const by = (list[index + 1]! - list[index]!) / 2;
  return moveLine(shares, line, by, Infinity, Infinity);
}

export interface PaneBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Where each chat is, as parts of the whole, in reading order. */
export function paneBoxes(shares: PaneShares): ReadonlyArray<PaneBox> {
  let top = 0;
  return shares.columns.flatMap((row, index) => {
    const height = shares.rows[index]!;
    let left = 0;
    const boxes = row.map((width) => {
      const box = { left, top, width, height };
      left += width;
      return box;
    });
    top += height;
    return boxes;
  });
}

/** The lines that can be dragged, each with where it is and how much is before it. */
export function paneLines(shares: PaneShares) {
  const boxes = paneBoxes(shares);
  let first = 0;
  return shares.columns.flatMap((row, index) => {
    const start = boxes[first]!;
    const lines = row.slice(0, -1).map((share, column) => {
      const { left, top, width, height } = boxes[first + column]!;
      return {
        line: { row: index, column } as PaneLine,
        at: left + width,
        from: top,
        size: height,
        share,
      };
    });
    first += row.length;
    if (index === shares.rows.length - 1) return lines;
    const share = shares.rows[index]!;
    return [
      ...lines,
      {
        line: { row: index, column: null } as PaneLine,
        at: start.top + share,
        from: 0,
        size: 1,
        share,
      },
    ];
  });
}
