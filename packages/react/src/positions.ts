// Positions that change between answers, such as a layout running in steps. They go straight
// to the canvas, without a React render per frame.

/** Where each node is now. `x[i]` and `y[i]` belong to `ids[i]`. */
export interface PositionFrame {
  ids: readonly string[];
  x: ArrayLike<number>;
  y: ArrayLike<number>;
}

export interface PositionStream {
  /** Hears every frame from now on. Returns the call that stops it. */
  subscribe(listener: (frame: PositionFrame) => void): () => void;
  /** The newest frame, or null before the first. A canvas that draws an answer late puts these positions back. */
  latest(): PositionFrame | null;
}

/** A stream and the call that sends a frame to everyone listening. */
export function createPositionStream(): PositionStream & { emit(frame: PositionFrame): void } {
  const listeners = new Set<(frame: PositionFrame) => void>();
  let newest: PositionFrame | null = null;
  return {
    latest: () => newest,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(frame) {
      newest = frame;
      for (const listener of listeners) listener(frame);
    },
  };
}

/**
 * The way from one frame to another: call it with 0 for the start and 1 for `to`. Nodes that
 * `from` does not have are at their place from the start. Null if nothing has to move.
 */
export function glide(from: PositionFrame | null, to: PositionFrame): ((part: number) => PositionFrame) | null {
  const row = new Map<string, number>();
  from?.ids.forEach((id, i) => row.set(id, i));
  const start = (of: "x" | "y") => to.ids.map((id, i) => {
    const at = row.get(id);
    return at === undefined ? to[of][i]! : from![of][at]!;
  });
  const [x, y] = [start("x"), start("y")];
  if (to.ids.every((_, i) => x[i] === to.x[i] && y[i] === to.y[i])) return null;
  return (part) => {
    if (part >= 1) return to;
    // Fast at first, slow at the end.
    const done = 1 - (1 - Math.max(part, 0)) ** 3;
    return {
      ids: to.ids,
      x: x.map((v, i) => v + (to.x[i]! - v) * done),
      y: y.map((v, i) => v + (to.y[i]! - v) * done),
    };
  };
}
