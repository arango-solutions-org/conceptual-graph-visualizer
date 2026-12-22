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
}

/** A stream and the call that sends a frame to everyone listening. */
export function createPositionStream(): PositionStream & { emit(frame: PositionFrame): void } {
  const listeners = new Set<(frame: PositionFrame) => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(frame) {
      for (const listener of listeners) listener(frame);
    },
  };
}
