// A graph that changes in place: an arena in the core, laid out a step at a time.
//
// The arena lives on a worker thread where the page allows one, and on this thread otherwise.
// Every call to it goes through one queue, so a layout step never runs in the middle of a
// change. After a change to the graph, the arena is resolved again and `graph` is the new
// answer. Between changes, layout frames go to `positions` without rendering React.

import {
  GraphWorkerClient,
  type DeltaReceipt,
  type DisplaySpec,
  type GraphDelta,
  type GraphView,
  type OntologyModel,
  type ThemeMode,
  type UndoState,
  type WasmBytes,
} from "@cgv/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useCoreReady } from "./core.js";
import type { ResolvedGraph } from "./graph.js";
import { createPositionStream, type PositionStream } from "./positions.js";

export type ArenaLayout = "barnesHut" | "linLog";

export interface GraphArenaInput {
  /** The bytes of `cgv_core.wasm`, for the worker. Null until they are fetched. */
  wasm: WasmBytes | null;
  /** A new object opens a new, empty arena. */
  ontology: OntologyModel;
  /** A new object restyles the graph. Its layout places nodes that arrive without a position. */
  spec: DisplaySpec;
  /** Overrides the spec's own theme. */
  theme?: ThemeMode;
  /** The force layout that runs after every change. Default `barnesHut`. */
  layout?: ArenaLayout;
  /** Layout ticks per animation frame. Default 1. */
  ticksPerFrame?: number;
  /**
   * ForceAtlas2's strong gravity. Without it, nodes with no edges drift far from the rest, and
   * a canvas that fits everything in view shrinks the graph to make room for them. Default true.
   */
  strongGravity?: boolean;
  /**
   * Keeps nodes from overlapping at the sizes the spec gives them. Sizes count as layout units,
   * so draw the graph with `GraphCanvas`'s `nodeScale="graph"`. Default true.
   */
  preventOverlap?: boolean;
}

export interface GraphArena extends UndoState {
  /** What to draw, or null before the first answer. Pass it to `GraphCanvas` with `incremental`. */
  graph: ResolvedGraph | null;
  /** Layout frames for `GraphCanvas`'s `positions`. */
  positions: PositionStream;
  /** True until the arena is open. */
  loading: boolean;
  /** The last thing that failed, if anything has. */
  error: Error | null;
  /** True when the arena runs on a worker thread. */
  usingWorker: boolean;
  /** The layout has come to rest; it starts again after the next change. */
  settled: boolean;
  /** Nodes held where they were put. */
  pinned: ReadonlySet<string>;
  /** Adds, updates, or removes nodes and edges. Resolves to the receipt, which says if it was refused. */
  apply: (delta: GraphDelta) => Promise<DeltaReceipt | null>;
  /** Removes the neighbours of a node that hang off it alone. */
  collapse: (id: string) => Promise<void>;
  pin: (id: string, at: { x: number; y: number }) => Promise<void>;
  unpin: (ids: string[]) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

const asError = (thrown: unknown): Error => (thrown instanceof Error ? thrown : new Error(String(thrown)));

interface Opened {
  client: GraphWorkerClient;
  handle: number;
}

/** The arena's answer as the canvas and the legend take it: nodes and edges in column order. */
function toResolved(frame: Awaited<ReturnType<GraphWorkerClient["resolve"]>>): ResolvedGraph {
  const columns = frame.resolved;
  if (!columns) throw new Error("@cgv/react: the arena answered without its resolved columns");
  const label = (i: number) => columns.strings[columns.nodes.label[i]!] ?? "";
  const view: GraphView = {
    nodes: frame.ids.map((id, i) => ({ id, label: label(i) })),
    edges: frame.edgeIds.map((id, k) => ({
      id,
      source: frame.ids[frame.index[2 * k]!]!,
      target: frame.ids[frame.index[2 * k + 1]!]!,
    })),
  };
  const order = { nodeOrder: frame.ids.map((_, i) => i), edgeOrder: frame.edgeIds.map((_, i) => i), droppedEdges: 0 };
  return { view, order, columns };
}

function pinnedOf(ids: readonly string[], flags: Uint8Array): Set<string> {
  const pinned = new Set<string>();
  ids.forEach((id, i) => {
    if ((flags[i]! & 1) === 1) pinned.add(id);
  });
  return pinned;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

export function useGraphArena({
  wasm,
  ontology,
  spec,
  theme,
  layout = "barnesHut",
  ticksPerFrame = 1,
  strongGravity = true,
  preventOverlap = true,
}: GraphArenaInput): GraphArena {
  const ready = useCoreReady();
  const [opened, setOpened] = useState<Opened | null>(null);
  const [graph, setGraph] = useState<ResolvedGraph | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [settled, setSettled] = useState(true);
  const [history, setHistory] = useState<UndoState>({ canUndo: false, canRedo: false });
  const [pinned, setPinned] = useState<ReadonlySet<string>>(new Set());
  const positions = useMemo(() => createPositionStream(), []);

  // Read by queued work when it runs, not when it was queued.
  const live = useRef({ spec, theme, layout, ticksPerFrame, strongGravity, preventOverlap });
  live.current = { spec, theme, layout, ticksPerFrame, strongGravity, preventOverlap };
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // One loop per open arena. `again` asks a running loop to step on after it would settle,
  // for a change that arrived while its last step was under way.
  const loop = useRef<{ owner: Opened | null; running: boolean; again: boolean }>({ owner: null, running: false, again: false });
  const nodeCount = useRef(0);
  const pinnedRef = useRef<ReadonlySet<string>>(pinned);

  const notePinned = useCallback((ids: readonly string[], flags: Uint8Array) => {
    const next = pinnedOf(ids, flags);
    if (!sameSet(next, pinnedRef.current)) {
      pinnedRef.current = next;
      setPinned(next);
    }
  }, []);

  /** Runs `job` after everything queued before it. A failure is kept in `error`. */
  const enqueue = useCallback(<T,>(job: () => Promise<T>): Promise<T | null> => {
    const next = queue.current.then(job).catch((thrown: unknown) => {
      setError(asError(thrown));
      return null;
    });
    queue.current = next;
    return next;
  }, []);

  useEffect(() => {
    if (!ready || !wasm) return;
    let closed = false;
    let mine: Opened | null = null;
    setOpened(null);
    setGraph(null);
    setError(null);
    void (async () => {
      try {
        const client = await GraphWorkerClient.create(wasm);
        if (closed) return client.dispose();
        const handle = await client.open(ontology);
        if (closed) return client.dispose();
        mine = { client, handle };
        nodeCount.current = 0;
        setHistory({ canUndo: false, canRedo: false });
        setSettled(true);
        setOpened(mine);
      } catch (thrown) {
        if (!closed) setError(asError(thrown));
      }
    })();
    return () => {
      closed = true;
      loop.current = { owner: null, running: false, again: false };
      if (mine) {
        const { client, handle } = mine;
        void client.close(handle).finally(() => client.dispose());
      }
    };
  }, [ready, wasm, ontology]);

  /** Steps the layout once per animation frame until it settles or the arena closes. */
  const wake = useCallback(() => {
    if (!opened) return;
    if (loop.current.owner !== opened) loop.current = { owner: opened, running: false, again: false };
    const state = loop.current;
    if (state.running) {
      state.again = true;
      return;
    }
    state.running = true;
    state.again = false;
    setSettled(false);
    const stop = () => {
      state.running = false;
      if (state === loop.current) setSettled(true);
    };
    const frame = () => {
      if (state !== loop.current || nodeCount.current === 0) return stop();
      state.again = false;
      void enqueue(async () => {
        const { layout: algorithm, ticksPerFrame: ticks, strongGravity: strong, preventOverlap: apart } = live.current;
        return opened.client.stepLayout(opened.handle, { ticks, algorithm, strongGravity: strong, preventOverlap: apart });
      }).then((stepped) => {
        if (state !== loop.current) return stop();
        if (stepped) {
          positions.emit({ ids: stepped.ids, x: stepped.x, y: stepped.y });
          notePinned(stepped.ids, stepped.flags);
        }
        if (!stepped || (stepped.settled && !state.again)) return stop();
        requestAnimationFrame(frame);
      });
    };
    requestAnimationFrame(frame);
  }, [opened, enqueue, positions, notePinned]);

  /** Resolves the arena again and draws the answer. */
  const redraw = useCallback(async (at: Opened) => {
    const { spec: current, theme: mode } = live.current;
    const frame = await at.client.resolve(at.handle, current, mode, { resolved: true });
    nodeCount.current = frame.ids.length;
    notePinned(frame.ids, frame.flags);
    setGraph(toResolved(frame));
  }, [notePinned]);

  // A new spec or theme restyles; nothing moves.
  useEffect(() => {
    if (!opened) return;
    void enqueue(() => redraw(opened));
  }, [opened, spec, theme, enqueue, redraw]);

  // A different layout runs from where the nodes are.
  useEffect(() => {
    if (opened && nodeCount.current > 0) wake();
  }, [layout, strongGravity, preventOverlap, opened, wake]);

  const change = useCallback(
    async <T extends Partial<UndoState>>(job: (at: Opened) => Promise<T>, restyle: boolean): Promise<T | null> => {
      if (!opened) return null;
      const result = await enqueue(async () => {
        const answer = await job(opened);
        if (answer.canUndo !== undefined && answer.canRedo !== undefined) {
          setHistory({ canUndo: answer.canUndo, canRedo: answer.canRedo });
        }
        if (restyle) await redraw(opened);
        return answer;
      });
      if (result) wake();
      return result;
    },
    [opened, enqueue, redraw, wake],
  );

  const apply = useCallback(
    async (delta: GraphDelta) => {
      const receipt = await change((at) => at.client.applyDelta(at.handle, delta), true);
      return receipt;
    },
    [change],
  );
  const collapse = useCallback(async (id: string) => {
    await change((at) => at.client.collapseNeighborhood(at.handle, id), true);
  }, [change]);
  const pin = useCallback(async (id: string, at: { x: number; y: number }) => {
    await change((open) => open.client.pinPositions(open.handle, { [id]: at }), false);
  }, [change]);
  const unpin = useCallback(async (ids: string[]) => {
    await change((at) => at.client.unpinNodes(at.handle, ids), false);
  }, [change]);
  const undo = useCallback(async () => {
    await change((at) => at.client.undo(at.handle), true);
  }, [change]);
  const redo = useCallback(async () => {
    await change((at) => at.client.redo(at.handle), true);
  }, [change]);

  return {
    graph,
    positions,
    loading: !opened && !error,
    error,
    usingWorker: opened?.client.usingWorker ?? false,
    settled,
    pinned,
    ...history,
    apply,
    collapse,
    pin,
    unpin,
    undo,
    redo,
  };
}
