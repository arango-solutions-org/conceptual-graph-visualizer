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
