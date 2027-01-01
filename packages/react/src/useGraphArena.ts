// A graph that changes in place: an arena in the core, laid out a step at a time.
//
// The arena lives on a worker thread where the page allows one, and on this thread otherwise.
// Every call to it goes through one queue, so a layout step never runs in the middle of a
// change. After a change to the graph, the arena is resolved again and `graph` is the new
// answer. Between changes, layout frames go to `positions` without rendering React.

import {
  type AdmissionRefusal,
  GraphWorkerClient,
  type ArenaArrangement,
  type ArenaFrame,
  type DeltaReceipt,
  type DisplaySpec,
  type GraphDelta,
  type GraphView,
  type GraphViewMeta,
  type OntologyModel,
  type ThemeMode,
  type UndoReceipt,
  type UndoState,
  type WasmBytes,
} from "@cgv/core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useCoreReady } from "./core.js";
import type { ResolvedGraph } from "./graph.js";
import { createPositionStream, glide, type PositionFrame, type PositionStream } from "./positions.js";
import { reducedMotion } from "./viewBox.js";

/** Runs step by step: nodes push apart and edges pull together. `linLog` draws clusters tighter. */
export type ForceLayout = "barnesHut" | "linLog";
export type ArenaLayout = ForceLayout | ArenaArrangement;

export const isForceLayout = (layout: ArenaLayout): layout is ForceLayout => layout === "barnesHut" || layout === "linLog";

/** How long nodes take to move to their places in a new arrangement. */
const GLIDE_MS = 400;

export interface GraphArenaInput {
  /** The bytes of `cgv_core.wasm`, for the worker. Null until they are fetched. */
  wasm: WasmBytes | null;
  /** A new object opens a new, empty arena. */
  ontology: OntologyModel;
  /** A new object restyles the graph. Its layout places nodes that arrive without a position. */
  spec: DisplaySpec;
  /** Overrides the spec's own theme. */
  theme?: ThemeMode;
  /**
   * How the graph is laid out, after every change to it and when this changes. A force layout
   * keeps placed nodes about where they are. The others arrange the whole graph again, and the
   * nodes glide to their places. Pinned nodes stay put in all of them. Default `barnesHut`.
   */
  layout?: ArenaLayout;
  /** Ticks of a force layout per animation frame. Default 1. */
  ticksPerFrame?: number;
  /**
   * ForceAtlas2's strong gravity. Without it, nodes with no edges drift far from the rest, and
   * a canvas that fits everything in view shrinks the graph to make room for them. Default true.
   */
  strongGravity?: boolean;
  /**
   * For a force layout; an arrangement always leaves nodes room. Keeps nodes from overlapping at
   * the sizes the spec gives them. Sizes count as layout units, so draw the graph with
   * `GraphCanvas`'s `nodeScale="graph"`. A new spec moves no node, so one with larger nodes can
   * leave some overlapping until the layout next runs. Default true.
   */
  preventOverlap?: boolean;
  /**
   * The settings that undo should cover, as JSON: whatever `spec`, `layout` and the like were
   * made from. When it changes, the change goes into the history. When it is undone or redone,
   * `onView` gets the settings to put back.
   */
  view?: unknown;
  onView?: (view: unknown) => void;
}

export interface GraphArena extends UndoState {
  /**
   * What to draw, or null before the first answer. Pass it to `GraphCanvas` with `incremental`.
   * Its `view.meta` is the `meta` of the last delta that had one, for `GraphStatusBanner`.
   */
  graph: ResolvedGraph | null;
  /** Layout frames for `GraphCanvas`'s `positions`. */
  positions: PositionStream;
  /** True until the arena is open. */
  loading: boolean;
  /** The last thing that failed. Cleared once the graph has been drawn again. */
  error: Error | null;
  /** True when the arena runs on a worker thread. */
  usingWorker: boolean;
  /** The layout has come to rest; it starts again after the next change. */
  settled: boolean;
  /** Nodes held where they were put. */
  pinned: ReadonlySet<string>;
  /**
   * Why the last `apply` was refused, until nodes or edges next change. Nothing changed, so the
   * graph's own `meta` does not say it: give this to `GraphStatusBanner` and `GraphCanvas`.
   */
  refused: AdmissionRefusal | null;
  /**
   * Adds, updates, or removes nodes and edges. Resolves to the receipt, which says if it was
   * refused, or to null if the call failed (see `error`). Like every change here, it may be
   * called before the arena is open and then runs once it is.
   *
   * A delta that depends on what is in the graph is best given as a function. It gets the graph
   * as it is when the changes before this one are made, such as an undo that is not drawn yet.
   * If it returns null, nothing changes and the answer is null.
   */
  apply: (delta: GraphDelta | ((graph: GraphView) => GraphDelta | null)) => Promise<DeltaReceipt | null>;
  /** Removes the neighbours of a node that hang off it alone. Resolves to what went, or to null if the call failed. */
  collapse: (id: string) => Promise<{ removedNodeIds: string[]; removedEdgeIds: string[] } | null>;
  pin: (id: string, at: { x: number; y: number }) => Promise<void>;
  /** Pins several nodes, by id, as one change. */
  pinAll: (at: Record<string, { x: number; y: number }>) => Promise<void>;
  unpin: (ids: string[]) => Promise<void>;
  /** Resolves, as `redo` does, to what went and what came back, or to null if the call failed. */
  undo: () => Promise<UndoReceipt | null>;
  redo: () => Promise<UndoReceipt | null>;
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
    // As the host gave it, so that a banner follows undo and redo too.
    ...(frame.meta ? { meta: frame.meta as unknown as GraphViewMeta } : {}),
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
  view,
  onView,
}: GraphArenaInput): GraphArena {
  const ready = useCoreReady();
  const [opened, setOpened] = useState<Opened | null>(null);
  const [graph, setGraph] = useState<ResolvedGraph | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [refusal, setRefusal] = useState<AdmissionRefusal | null>(null);
  const [settled, setSettled] = useState(true);
  const [history, setHistory] = useState<UndoState>({ canUndo: false, canRedo: false });
  const [pinned, setPinned] = useState<ReadonlySet<string>>(new Set());
  const positions = useMemo(() => createPositionStream(), []);

  // Read by queued work when it runs, not when it was queued.
  const live = useRef({ spec, theme, layout, ticksPerFrame, strongGravity, preventOverlap });
  // Once committed, and before the effects below. React can put a render aside half way, and a step
  // must not run a layout that the history has yet to hear of.
  useLayoutEffect(() => {
    live.current = { spec, theme, layout, ticksPerFrame, strongGravity, preventOverlap };
  });
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // One loop per open arena. `again` asks a running loop to step on after it would settle,
  // for a change that arrived while its last step was under way.
  const loop = useRef<{ owner: Opened | null; running: boolean; again: boolean }>({ owner: null, running: false, again: false });
  const nodeCount = useRef(0);
  /** The arena's graph as of the last change, maybe before React has rendered it. */
  const newest = useRef<GraphView>({ nodes: [], edges: [] });
  const onViewRef = useRef(onView);
  onViewRef.current = onView;
  /** The settings last seen, and the arena they were seen with. */
  const seen = useRef<{ at: Opened; view: string; layout: string } | null>(null);
  /** The settings the arena's history has as the current ones. */
  const recorded = useRef<string | null>(null);
  /** Changed settings on their way into the history. */
  const unrecorded = useRef(0);
  /** Settings given to `onView` that have not come back as `view` yet. */
  const coming = useRef<string[]>([]);
  /** Counts them. Set along with the host's own state, so the effect that looks for them runs even
   *  if an undo and a redo have left `view` as it was. */
  const [given, setGiven] = useState(0);
  const pinnedRef = useRef<ReadonlySet<string>>(pinned);

  const notePinned = useCallback((ids: readonly string[], flags: Uint8Array) => {
    const next = pinnedOf(ids, flags);
    if (!sameSet(next, pinnedRef.current)) {
      pinnedRef.current = next;
      setPinned(next);
    }
  }, []);

  /** The open arena, or null while there is none. Work for any other arena is out of date. */
  const current = useRef<Opened | null>(null);
  /** Changes asked for before the arena is open. Null tells them there will be none. */
  const waiting = useRef<Array<(at: Opened | null) => void>>([]);
  /** No arena is coming: opening one failed, or the component is gone. */
  const refused = useRef(false);
  /** The arena changed but could not be drawn, so its layout has yet to run. */
  const unlaid = useRef(false);
  const tellWaiting = useCallback((at: Opened | null) => {
    refused.current = at === null;
    for (const tell of waiting.current.splice(0)) tell(at);
  }, []);
  useEffect(() => {
    refused.current = false;
    return () => tellWaiting(null);
  }, [tellWaiting]);

  /**
   * Runs `job` on `at` after everything queued before it. A failure is kept in `error`. Once
   * the arena has closed, its jobs do not run and what they report is ignored.
   */
  const enqueue = useCallback(<T,>(at: Opened, job: () => Promise<T>): Promise<T | null> => {
    const next = queue.current
      .then(() => (current.current === at ? job() : null))
      .catch((thrown: unknown) => {
        if (current.current === at) setError(asError(thrown));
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
    setRefusal(null);
    setError(null);
    setHistory({ canUndo: false, canRedo: false });
    setSettled(true);
    pinnedRef.current = new Set();
    setPinned(pinnedRef.current);
    nodeCount.current = 0;
    newest.current = { nodes: [], edges: [] };
    refused.current = false;
    unlaid.current = false;
    coming.current = [];
    unrecorded.current = 0;
    void (async () => {
      let client: GraphWorkerClient | null = null;
      try {
        client = await GraphWorkerClient.create(wasm);
        if (closed) return client.dispose();
        const handle = await client.open(ontology);
        if (closed) return client.dispose();
        mine = { client, handle };
        current.current = mine;
        setOpened(mine);
        tellWaiting(mine);
      } catch (thrown) {
        client?.dispose();
        if (closed) return;
        setError(asError(thrown));
        tellWaiting(null);
      }
    })();
    return () => {
      closed = true;
      current.current = null;
      loop.current = { owner: null, running: false, again: false };
      if (mine) {
        const { client, handle } = mine;
        void client.close(handle).finally(() => client.dispose());
      }
    };
  }, [ready, wasm, ontology, tellWaiting]);

  /** Steps the layout once per animation frame until it settles or the arena closes. */
  const wake = useCallback((at: Opened) => {
    if (current.current !== at) return;
    if (loop.current.owner !== at) loop.current = { owner: at, running: false, again: false };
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
    const send = (to: PositionFrame) => {
      try {
        positions.emit(to);
      } catch (thrown) {
        setError(asError(thrown)); // A listener failed. The layout goes on.
      }
    };
    const rest = () => {
      if (state.again) requestAnimationFrame(frame);
      else stop();
    };
    /** Moves the nodes from where they are drawn to where the core now has them. */
    const glideTo = (to: PositionFrame) => {
      const way = glide(positions.latest(), to);
      if (!way) return rest();
      const from = performance.now();
      let sent = positions.latest();
      const move = (now: number) => {
        if (state !== loop.current) return stop();
        // A pin or a new answer has put the nodes somewhere since: go on from there.
        if (positions.latest() !== sent) return rest();
        // As when the layout is changed again. A force layout runs from where the core has them.
        if (state.again && !isForceLayout(live.current.layout)) return rest();
        const part = reducedMotion() ? 1 : (now - from) / GLIDE_MS;
        send(way(part));
        sent = positions.latest();
        if (part < 1) requestAnimationFrame(move);
        else rest();
      };
      requestAnimationFrame(move);
    };
    let waited = 0;
    const frame = () => {
      if (state !== loop.current || nodeCount.current === 0) return stop();
      // After an undo, not before the host has put its layout back. One that never does cannot
      // hold the layout up for good.
      if (coming.current.length > 0) {
        if (++waited < 60) return void requestAnimationFrame(frame);
        coming.current = [];
      }
      waited = 0;
      state.again = false;
      let arranged = false;
      let early = false;
      void enqueue<ArenaFrame | null>(at, async () => {
        // The layout has changed while this step was in the queue, and the history has yet to
        // hear of it, or the host of an undo. Stepping now would lose where the nodes are.
        if (coming.current.length > 0 || unrecorded.current > 0) {
          early = true;
          return null;
        }
        const { layout: algorithm, ticksPerFrame: ticks, strongGravity: strong, preventOverlap: apart } = live.current;
        if (isForceLayout(algorithm)) {
          return at.client.stepLayout(at.handle, { ticks, algorithm, strongGravity: strong, preventOverlap: apart });
        }
        arranged = true;
        return at.client.arrange(at.handle, algorithm, { keep: true });
      }).then((stepped) => {
        if (early && state === loop.current) return void requestAnimationFrame(frame);
        if (state !== loop.current || !stepped) return stop();
        notePinned(stepped.ids, stepped.flags);
        const to = { ids: stepped.ids, x: stepped.x, y: stepped.y };
        if (arranged) return glideTo(to);
        send(to);
        if (stepped.settled) rest();
        else requestAnimationFrame(frame);
      });
    };
    requestAnimationFrame(frame);
  }, [enqueue, positions, notePinned]);

  /** Resolves the arena again and draws the answer. */
  const redraw = useCallback(async (at: Opened) => {
    const { spec: wanted, theme: mode } = live.current;
    const frame = await at.client.resolve(at.handle, wanted, mode, { resolved: true });
    if (current.current !== at) return;
    nodeCount.current = frame.ids.length;
    notePinned(frame.ids, frame.flags);
    const next = toResolved(frame);
    newest.current = next.view;
    setGraph(next);
    // React draws the answer when it gets to it, maybe after the next layout frames. The stream
    // always holds the newest positions, so the canvas can tell.
    positions.emit({ ids: frame.ids, x: frame.x, y: frame.y });
    setError(null);
  }, [notePinned, positions]);

  // Changed settings go into the history. A layout effect, so that they do before the effects
  // below act on them.
  const viewText = view === undefined ? null : JSON.stringify(view);
  useLayoutEffect(() => {
    // An arena that is closing takes no more changes.
    if (!opened || current.current !== opened || viewText === null) {
      seen.current = null;
      return;
    }
    const now = { at: opened, view: viewText, layout: JSON.stringify([layout, strongGravity, preventOverlap]) };
    const was = seen.current;
    seen.current = now;
    const back = coming.current.lastIndexOf(viewText);
    if (back >= 0) {
      coming.current.splice(0, back + 1);
      return;
    }
    if (!was || was.at !== opened) {
      recorded.current = viewText;
      return;
    }
    if (was.view === viewText) return;
    unrecorded.current++;
    void enqueue(opened, async () => {
      // An undo that was already in the queue may have changed what this comes after.
      const before = recorded.current ?? was.view;
      const relaid = was.layout !== now.layout || before !== was.view;
      recorded.current = viewText;
      if (before === viewText) return;
      // As text, which comes back as it was: the core may put the keys of an object in another order.
      const change = { before, after: viewText, layout: relaid };
      const state = await opened.client.rememberView(opened.handle, change);
      if (current.current === opened) setHistory({ canUndo: state.canUndo, canRedo: state.canRedo });
    }).finally(() => {
      if (current.current === opened) unrecorded.current--;
    });
  }, [opened, viewText, layout, strongGravity, preventOverlap, given, enqueue]);

  // A new spec or theme restyles; nothing moves.
  useEffect(() => {
    if (!opened) return;
    void enqueue(opened, async () => {
      await redraw(opened);
      if (unlaid.current) wake(opened);
      unlaid.current = false;
    });
  }, [opened, spec, theme, enqueue, redraw, wake]);

  // A different layout runs from where the nodes are.
  useEffect(() => {
    if (opened && nodeCount.current > 0) wake(opened);
  }, [layout, strongGravity, preventOverlap, opened, wake]);

  const change = useCallback(
    async <T extends Partial<UndoState>>(job: (at: Opened) => Promise<T | null>, restyle: boolean): Promise<T | null> => {
      if (refused.current) return null;
      const at = current.current ?? (await new Promise<Opened | null>((tell) => waiting.current.push(tell)));
      if (!at) return null;
      const result = await enqueue(at, async () => {
        const answer = await job(at);
        if (answer === null || current.current !== at) return answer;
        if (answer.canUndo !== undefined && answer.canRedo !== undefined) {
          setHistory({ canUndo: answer.canUndo, canRedo: answer.canRedo });
        }
        if (restyle) {
          setRefusal((answer as DeltaReceipt).refused ?? null);
          // The change is made, whether or not it can be drawn: its answer stands.
          await redraw(at).catch((thrown: unknown) => {
            if (current.current !== at) return;
            setError(asError(thrown));
            unlaid.current = true;
          });
        }
        return answer;
      });
      if (result) wake(at);
      return result;
    },
    [enqueue, redraw, wake],
  );

  const apply = useCallback(
    (delta: GraphDelta | ((graph: GraphView) => GraphDelta | null)) =>
      change<DeltaReceipt>(async (at) => {
        const wanted = typeof delta === "function" ? delta(newest.current) : delta;
        return wanted && at.client.applyDelta(at.handle, wanted);
      }, true),
    [change],
  );
  const collapse = useCallback((id: string) => change((at) => at.client.collapseNeighborhood(at.handle, id), true), [change]);
  const pinAll = useCallback(async (places: Record<string, { x: number; y: number }>) => {
    await change(async (open) => {
      const answer = await open.client.pinPositions(open.handle, places);
      // The newest frame is from before the pin.
      const frame = positions.latest();
      if (frame) {
        const [x, y] = [Array.from(frame.x), Array.from(frame.y)];
        frame.ids.forEach((id, i) => {
          const at = Object.hasOwn(places, id) ? places[id] : undefined;
          if (!at) return;
          x[i] = at.x;
          y[i] = at.y;
        });
        positions.emit({ ids: frame.ids, x, y });
      }
      return answer;
    }, false);
  }, [change, positions]);
  const pin = useCallback((id: string, at: { x: number; y: number }) => pinAll({ [id]: at }), [pinAll]);
  const unpin = useCallback(async (ids: string[]) => {
    await change((at) => at.client.unpinNodes(at.handle, ids), false);
  }, [change]);
  const travel = useCallback((way: "undo" | "redo") =>
    change<UndoReceipt>(async (at) => {
      const answer = await at.client[way](at.handle);
      if (typeof answer.view === "string" && onViewRef.current && current.current === at) {
        const text = answer.view;
        recorded.current = text;
        // Someone has chosen again since they asked for this: that choice stands.
        if (unrecorded.current > 0) return answer;
        if ((coming.current.at(-1) ?? seen.current?.view) !== text) coming.current.push(text);
        onViewRef.current(JSON.parse(text));
        setGiven((n) => n + 1);
      }
      return answer;
    }, true), [change]);
  const undo = useCallback(() => travel("undo"), [travel]);
  const redo = useCallback(() => travel("redo"), [travel]);

  return {
    graph,
    positions,
    loading: !opened && !error,
    error,
    usingWorker: opened?.client.usingWorker ?? false,
    settled,
    pinned,
    ...history,
    refused: refusal,
    apply,
    collapse,
    pin,
    pinAll,
    unpin,
    undo,
    redo,
  };
}
