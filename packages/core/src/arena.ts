/**
 * Mutable graph arena. The rules live in the Rust core. When `Worker` exists, layout and
 * repaints run on that thread and columns come back as transferable buffers. Node and other
 * hosts without `Worker` call the already loaded module on this thread.
 */

import { type DisplaySpec } from "./spec.js";
import { type ResolvedColumns } from "./resolve.js";
import { type OntologyModel } from "./ontology.js";
import { type ProvenanceInfo } from "./view.js";
import { call, readArenaColumns, type ArenaColumnBuffers, type WasmBytes } from "./wasm.js";

export interface ArenaNodeDelta {
  id: string;
  label?: string;
  class?: string;
  classes?: string[];
  attributes?: Record<string, unknown>;
  attributeState?: Record<string, "present" | "null" | "partial">;
  provenance?: ProvenanceInfo;
  x?: number;
  y?: number;
  /** `x` and `y` are only where a force layout starts from. Without it they count as laid out. */
  provisional?: boolean;
}

export interface ArenaEdgeDelta {
  id: string;
  source: string;
  target: string;
  label?: string;
  property?: string;
  attributes?: Record<string, unknown>;
  attributeState?: Record<string, "present" | "null" | "partial">;
  synthetic?: boolean;
  provenance?: ProvenanceInfo;
}

export interface GraphDelta {
  upsertNodes?: ArenaNodeDelta[];
  upsertEdges?: ArenaEdgeDelta[];
  removeNodeIds?: string[];
  removeEdgeIds?: string[];
  anchorSeedIds?: string[];
  meta?: Record<string, unknown>;
}

export interface AdmissionRefusal {
  code: "ADMISSION_REFUSED";
  message: string;
  nodes: number;
  nodeLimit: number;
  edges: number;
  edgeLimit: number;
}

/** Whether there is a change to undo or redo, after the call that returned it. */
export interface UndoState {
  canUndo: boolean;
  canRedo: boolean;
}

export interface DeltaReceipt extends Partial<UndoState> {
  nodeCount?: number;
  edgeCount?: number;
  upserted?: Array<Record<string, unknown>>;
  /** Set instead of the rest when the delta would pass the admission ceiling; nothing changed. */
  refused?: AdmissionRefusal;
}

/**
 * Arrangements of a whole graph:
 * - `radial`: rings around the node with the most neighbours, by distance from it.
 * - `circular`, `grid`: in the order of the ids.
 * - `layeredDag`: rows by longest path, sources at the top.
 * - `random`: scattered; the seed decides how.
 *
 * `radial` and `layeredDag` treat each connected part by itself and set the parts side by side.
 */
export type ArenaArrangement = "radial" | "circular" | "grid" | "layeredDag" | "random";

export interface ArenaFrame extends ArenaColumnBuffers {
  ids: string[];
  edgeIds: string[];
  theme?: string;
  /**
   * Tick within the current force run. An edge change, pin, or unpin after the run has
   * cooled starts a short warm run, so this goes back to 0. Removing nodes does not.
   */
  tick?: number;
  /** The current run has cooled: further steps move nothing until the graph changes. */
  settled?: boolean;
  /**
   * From `resolve` with `{ resolved: true }`: the full answer, the shape `GraphSession`'s
   * `resolveColumns` gives, with nodes in the order of `ids` and edges in the order of `edgeIds`.
   */
  resolved?: ResolvedColumns;
  /** With `resolved`: the `meta` the last delta that had one gave, or null. */
  meta?: Record<string, unknown> | null;
}

/**
 * What an undo or redo did, as a delta. `upsertNodes` and `upsertEdges` hold the restored
 * records as `describeArena` reports them; `removeNodeIds` and `removeEdgeIds` what it took
 * away. `anchorSeedIds` and `meta` are present only when they changed. `delta` is null when
 * there was nothing to undo or redo.
 */
export interface UndoReceipt extends UndoState {
  delta: {
    upsertNodes: Array<Record<string, unknown>>;
    upsertEdges: Array<Record<string, unknown>>;
    removeNodeIds: string[];
    removeEdgeIds: string[];
    anchorSeedIds?: string[];
    meta?: Record<string, unknown> | null;
  } | null;
  nodeCount: number;
  edgeCount: number;
  /** The settings to restore, if the change was one from `rememberView`. */
  view?: unknown;
}

interface WorkerLike {
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
}

interface WorkerReply {
  id: number;
  ok?: unknown;
  error?: string;
  columns?: ArenaColumnBuffers;
}

const WORKER_SOURCE = `
let wasm = null;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
function put(text) {
  const bytes = encoder.encode(text);
  const pointer = wasm.cgv_alloc(bytes.length);
  new Uint8Array(wasm.memory.buffer, pointer, bytes.length).set(bytes);
  return [pointer, bytes.length];
}
function call(op, input) {
  const [opPointer, opLength] = put(op);
  const [inputPointer, inputLength] = put(JSON.stringify(input));
  const packed = wasm.cgv_call(opPointer, opLength, inputPointer, inputLength);
  wasm.cgv_free(opPointer, opLength);
  wasm.cgv_free(inputPointer, inputLength);
  const pointer = Number(packed >> 32n);
  const length = Number(packed & 0xffffffffn);
  const answer = decoder.decode(new Uint8Array(wasm.memory.buffer, pointer, length));
  wasm.cgv_free(pointer, length);
  const parsed = JSON.parse(answer);
  if (parsed.error) throw new Error(typeof parsed.error === "string" ? parsed.error : JSON.stringify(parsed.error));
  return parsed.ok;
}
function take(handle, kind, Ctor, bytes) {
  // Same reading as columnSpan in wasm.ts: 0 is an empty column, the 0x80000000 bit an error.
  const packed = BigInt.asUintN(64, wasm.cgv_arena_columns(handle, kind));
  if (packed === 0n) return new Ctor(0);
  const pointer = Number(packed >> 32n);
  const low = Number(packed & 0xffffffffn);
  if (low >= 0x80000000) {
    const messageLength = low - 0x80000000;
    const message = decoder.decode(new Uint8Array(wasm.memory.buffer, pointer, messageLength));
    wasm.cgv_free(pointer, messageLength);
    throw new Error("readArenaColumns: " + message);
  }
  const length = low;
  const copy = new Ctor(length / bytes);
  copy.set(new Ctor(wasm.memory.buffer, pointer, copy.length));
  wasm.cgv_free_aligned(pointer, length);
  return copy;
}
function columnsOf(handle) {
  return {
    x: take(handle, 0, Float32Array, 4),
    y: take(handle, 1, Float32Array, 4),
    size: take(handle, 2, Float32Array, 4),
    color: take(handle, 3, Uint32Array, 4),
    index: take(handle, 4, Uint32Array, 4),
    shape: take(handle, 5, Uint8Array, 1),
    flags: take(handle, 6, Uint8Array, 1),
  };
}
self.onmessage = async (event) => {
  const message = event.data;
  try {
    if (message.type === "init") {
      const instantiated = await WebAssembly.instantiate(message.wasm);
      wasm = instantiated.instance.exports;
      self.postMessage({ id: message.id, ok: true });
      return;
    }
    const ok = call(message.op, message.input);
    if (ok && typeof ok === "object") delete ok.xy;
    if (message.columns) {
      const columns = columnsOf(message.handle);
      const transfer = [columns.x.buffer, columns.y.buffer, columns.size.buffer, columns.color.buffer, columns.index.buffer, columns.shape.buffer, columns.flags.buffer];
      self.postMessage({ id: message.id, ok, columns }, transfer);
      return;
    }
    self.postMessage({ id: message.id, ok });
  } catch (error) {
    self.postMessage({ id: message.id, error: error instanceof Error ? error.message : String(error) });
  }
};
`;

function wasmBuffer(bytes: WasmBytes): ArrayBuffer {
  const view = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer as ArrayBuffer;
}

/**
 * One arena, either on a worker thread or, where `Worker` is missing, on this thread.
 * Close it when the graph is replaced: the core keeps the arena until then.
 */
export class GraphWorkerClient {
  readonly usingWorker: boolean;
  private worker: WorkerLike | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (value: WorkerReply) => void; reject: (error: Error) => void }>();

  private constructor(usingWorker: boolean) {
    this.usingWorker = usingWorker;
  }

  /** `wasmBytes` starts the worker. Hosts that already called `init` can pass the same bytes. */
  static async create(wasmBytes: WasmBytes): Promise<GraphWorkerClient> {
    const scope = globalThis as {
      Worker?: new (url: string) => WorkerLike;
      Blob?: new (parts: string[], options: { type: string }) => unknown;
      URL?: { createObjectURL(blob: unknown): string; revokeObjectURL(url: string): void };
    };
    if (scope.Worker && scope.Blob && scope.URL) {
      try {
        const client = new GraphWorkerClient(true);
        const blob = new scope.Blob([WORKER_SOURCE], { type: "text/javascript" });
        const url = scope.URL.createObjectURL(blob);
        const worker = new scope.Worker(url);
        scope.URL.revokeObjectURL(url);
        client.worker = worker;
        worker.onmessage = (event) => client.onMessage(event.data);
        worker.onerror = (event) => client.failAll(event.message ?? "graph worker failed");
        const wasm = wasmBuffer(wasmBytes);
        try {
          await client.rpc({ type: "init", wasm }, [wasm]);
        } catch (failed) {
          // A page whose content security policy refuses blob: workers ends up here.
          worker.terminate();
          throw failed;
        }
        return client;
      } catch {
        // The direct module on this thread answers the same calls.
      }
    }
    return new GraphWorkerClient(false);
  }

  async open(ontology: OntologyModel): Promise<number> {
    const opened = (await this.raw("openArena", { ontology }, false)).ok as { handle: number };
    return opened.handle;
  }

  async applyDelta(handle: number, delta: GraphDelta): Promise<DeltaReceipt> {
    return (await this.raw("applyDelta", { handle, ...delta }, false)).ok as DeltaReceipt;
  }

  async pinPositions(
    handle: number,
    positionsById: Record<string, { x: number; y: number }>,
  ): Promise<UndoState & { pinned: string[] }> {
    return (await this.raw("pinPositions", { handle, positions: positionsById }, false)).ok as UndoState & { pinned: string[] };
  }

  async unpinNodes(handle: number, nodeIds: string[]): Promise<UndoState & { unpinned: string[] }> {
    return (await this.raw("unpinNodes", { handle, nodeIds }, false)).ok as UndoState & { unpinned: string[] };
  }

  async collapseNeighborhood(
    handle: number,
    seedId: string,
  ): Promise<UndoState & { removedNodeIds: string[]; removedEdgeIds: string[]; nodeIds: string[]; edgeIds: string[] }> {
    return (await this.raw("collapseNeighborhood", { handle, seedId }, false)).ok as UndoState & {
      removedNodeIds: string[];
      removedEdgeIds: string[];
      nodeIds: string[];
      edgeIds: string[];
    };
  }

  /**
   * Places nodes that have no position yet, styles every node and edge, and returns the packed
   * columns. With `{ resolved: true }` the frame also carries the full answer as `resolved`,
   * which is what a canvas draws.
   */
  async resolve(handle: number, spec: DisplaySpec, theme?: string, options: { resolved?: boolean } = {}): Promise<ArenaFrame> {
    const { ok, columns } = await this.raw("resolveArena", { handle, spec, theme, resolved: options.resolved ?? false }, true);
    const body = ok as { ids: string[]; edgeIds: string[]; theme: string; resolved?: ResolvedColumns; meta?: Record<string, unknown> | null };
    return {
      ids: body.ids,
      edgeIds: body.edgeIds,
      theme: body.theme,
      ...(body.resolved ? { resolved: body.resolved, meta: body.meta ?? null } : {}),
      ...(columns as ArenaColumnBuffers),
    };
  }

  /**
   * Arranges the whole graph in one step. Every free node moves to its place, with room for the
   * size it was last resolved at; pinned nodes stay. A force layout stepped afterwards starts a
   * new run from there. Like layout steps, this is not a change that `undo` takes back; `rememberView`
   * makes it one. With `keep`, nothing moves if the nodes still stand as this arrangement left
   * them, even if a new spec has changed their sizes since.
   */
  async arrange(handle: number, algorithm: ArenaArrangement, options: { seed?: number; keep?: boolean } = {}): Promise<ArenaFrame> {
    const { ok, columns } = await this.raw("arrangeArena", { handle, algorithm, ...options }, true);
    const body = ok as { ids: string[]; edgeIds: string[]; tick: number; settled: boolean };
    return { ids: body.ids, edgeIds: body.edgeIds, tick: body.tick, settled: body.settled, ...(columns as ArenaColumnBuffers) };
  }

  async stepLayout(
    handle: number,
    options: {
      ticks?: number;
      algorithm?: "barnesHut" | "linLog" | "radial" | "layeredDag";
      seed?: number;
      linLog?: boolean;
      dissuadeHubs?: boolean;
      /** ForceAtlas2's strong gravity: nodes with no edges stay near the rest. A change restarts the run. */
      strongGravity?: boolean;
      /**
       * Moves nodes apart until none overlaps another at the sizes they were last resolved at.
       * Sizes count as canvas units, the units of the positions. Applies to `barnesHut` and
       * `linLog`. Nodes already placed hold still while new ones find room, and give way at the
       * end of the run if they still overlap. Pinned nodes never move. A change restarts the run,
       * but a resolve with other sizes does not.
       */
      preventOverlap?: boolean;
    } = {},
  ): Promise<ArenaFrame> {
    const { ok, columns } = await this.raw("stepLayout", { handle, ...options }, true);
    const body = ok as { ids: string[]; edgeIds: string[]; tick: number; settled: boolean };
    return { ids: body.ids, edgeIds: body.edgeIds, tick: body.tick, settled: body.settled, ...(columns as ArenaColumnBuffers) };
  }

  /**
   * Undoes the latest delta, collapse, pin, unpin, or `rememberView`. Layout steps and repaints are not undone:
   * a node that survives keeps the position the layout gave it, except that undoing a pin or
   * unpin puts the node back where it was. Up to 100 changes are kept. As after a delta that
   * changes the node set, columns are rebuilt by the next resolve, step, or pin.
   */
  async undo(handle: number): Promise<UndoReceipt> {
    return (await this.raw("undoArena", { handle }, false)).ok as UndoReceipt;
  }

  /**
   * Puts a change of the host's own settings, such as the chosen layout or style, into the
   * history. `undo` and `redo` give `before` or `after` back as `view`, for the host to apply.
   * With `layout`, call it before the new layout runs: undoing it also puts the nodes back.
   */
  async rememberView(handle: number, change: { before: unknown; after: unknown; layout?: boolean }): Promise<UndoState> {
    return (await this.raw("rememberView", { handle, ...change }, false)).ok as UndoState;
  }

  /** Redoes the latest undo. Any new change since then ends redo. */
  async redo(handle: number): Promise<UndoReceipt> {
    return (await this.raw("redoArena", { handle }, false)).ok as UndoReceipt;
  }

  async close(handle: number): Promise<boolean> {
    return (await this.raw("closeArena", { handle }, false)).ok as boolean;
  }

  dispose(): void {
    this.failAll("graph worker disposed");
    this.worker?.terminate();
    this.worker = null;
  }

  private async raw(op: string, input: object, withColumns: boolean): Promise<{ ok: unknown; columns?: ArenaColumnBuffers }> {
    const handle = "handle" in input ? Number((input as { handle: number }).handle) : undefined;
    if (this.worker) {
      const reply = await this.rpc({ type: "op", op, input, columns: withColumns, handle });
      if (reply.error) throw new Error(`@cgv/core ${op}: ${reply.error}`);
      return { ok: reply.ok, columns: reply.columns };
    }
    const ok = call(op, input);
    if (!withColumns || handle === undefined) return { ok };
    return { ok, columns: readArenaColumns(handle) };
  }

  private rpc(message: Record<string, unknown>, transfer?: ArrayBuffer[]): Promise<WorkerReply> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker?.postMessage({ ...message, id }, transfer);
    });
  }

  private onMessage(data: unknown): void {
    const message = data as WorkerReply;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    pending.resolve(message);
  }

  private failAll(message: string): void {
    for (const pending of this.pending.values()) pending.reject(new Error(message));
    this.pending.clear();
  }
}
