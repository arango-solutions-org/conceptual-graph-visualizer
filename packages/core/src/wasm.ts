/**
 * The boundary to the Rust contract core (crates/cgv-core), built to WebAssembly.
 *
 * The core has one entry point: an operation name and a JSON document in, a JSON document
 * out. Everything else in this package is types plus thin calls through `call`.
 *
 * This file imports nothing, so it runs unchanged in Node, in a bundle, and inlined into a
 * single HTML file.
 */

/** The bytes of `cgv_core.wasm`. */
export type WasmBytes = ArrayBuffer | ArrayBufferView;

// The few parts of the WebAssembly JavaScript API this file uses. They are declared here
// because the package compiles without the DOM library, which is where TypeScript keeps them.
declare const WebAssembly: {
  Module: new (bytes: WasmBytes) => object;
  Instance: new (module: object) => { exports: unknown };
  instantiate(bytes: WasmBytes): Promise<{ instance: { exports: unknown } }>;
  instantiateStreaming(response: Response): Promise<{ instance: { exports: unknown } }>;
};

interface CoreExports {
  memory: { buffer: ArrayBuffer };
  cgv_alloc(length: number): number;
  cgv_free(pointer: number, length: number): void;
  cgv_free_aligned(pointer: number, length: number): void;
  cgv_call(opPointer: number, opLength: number, inputPointer: number, inputLength: number): bigint;
  cgv_arena_columns(handle: number, kind: number): bigint;
}

/** Flat columns of one arena, copied out of wasm memory. */
export interface ArenaColumnBuffers {
  x: Float32Array;
  y: Float32Array;
  size: Float32Array;
  color: Uint32Array;
  index: Uint32Array;
  shape: Uint8Array;
  flags: Uint8Array;
}

let wasm: CoreExports | null = null;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** True once the module is loaded and the functions of this package can be called. */
export function isReady(): boolean {
  return wasm !== null;
}

/**
 * Loads the core. Await this once before calling anything else, unless the package was
 * imported in Node, where the module is already loaded at import.
 *
 * `source` is the bytes of `cgv_core.wasm`, or a `fetch` of it. Calling `init` again after
 * the module is loaded does nothing, so open graph sessions are never dropped by a second call.
 */
export async function init(source: WasmBytes | Response | Promise<WasmBytes | Response>): Promise<void> {
  if (wasm) return;
  const loaded = await source;
  const { instance } =
    typeof Response !== "undefined" && loaded instanceof Response
      ? await WebAssembly.instantiateStreaming(loaded)
      : await WebAssembly.instantiate(loaded as WasmBytes);
  wasm ??= instance.exports as CoreExports;
}

/** Loads the core on the calling thread. For Node, workers and tests. */
export function initSync(bytes: WasmBytes): void {
  if (wasm) return;
  wasm = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports as CoreExports;
}

function put(core: CoreExports, text: string): [pointer: number, length: number] {
  const bytes = encoder.encode(text);
  const pointer = core.cgv_alloc(bytes.length);
  new Uint8Array(core.memory.buffer, pointer, bytes.length).set(bytes);
  return [pointer, bytes.length];
}

/** Runs one core operation on JSON text and returns its JSON answer as text, unparsed. */
export function callRaw(op: string, inputJson: string): string {
  if (!wasm) throw new Error("@cgv/core: the core is not loaded; await init() first");
  const [opPointer, opLength] = put(wasm, op);
  const [inputPointer, inputLength] = put(wasm, inputJson);
  const packed = wasm.cgv_call(opPointer, opLength, inputPointer, inputLength);
  wasm.cgv_free(opPointer, opLength);
  wasm.cgv_free(inputPointer, inputLength);
  const pointer = Number(packed >> 32n);
  const length = Number(packed & 0xffffffffn);
  const answer = decoder.decode(new Uint8Array(wasm.memory.buffer, pointer, length));
  wasm.cgv_free(pointer, length);
  return answer;
}

/**
 * Runs one core operation and returns its answer, or throws what the core reported.
 * The input crosses as JSON, so `undefined` fields are left out and `NaN` arrives as `null`.
 */
export function call<T>(op: string, input: unknown): T {
  const answer = JSON.parse(callRaw(op, JSON.stringify(input))) as { ok: T } | { error: string };
  if ("error" in answer) throw new Error(`@cgv/core ${op}: ${answer.error}`);
  return answer.ok;
}

/** Version of the Rust core inside the loaded module. */
export function coreVersion(): string {
  return call("version", {});
}

/** Set in the low word of a `cgv_arena_columns` result when it carries an error message. */
const COLUMN_ERROR = 0x8000_0000;

/**
 * One column's place in wasm memory, or null when the column is empty (an arena without edges
 * has no edge indices). Throws the core's message when the column cannot be read.
 */
function columnSpan(handle: number, kind: number): { pointer: number; length: number } | null {
  if (!wasm || typeof wasm.cgv_arena_columns !== "function") {
    throw new Error("@cgv/core: this module has no arena column exports; rebuild cgv_core.wasm");
  }
  // The export returns an i64, which arrives signed; read it as the u64 the core wrote.
  const packed = BigInt.asUintN(64, wasm.cgv_arena_columns(handle, kind));
  if (packed === 0n) return null;
  const pointer = Number(packed >> 32n);
  const low = Number(packed & 0xffffffffn);
  if (low >= COLUMN_ERROR) {
    const length = low - COLUMN_ERROR;
    const message = decoder.decode(new Uint8Array(wasm.memory.buffer, pointer, length));
    wasm.cgv_free(pointer, length);
    throw new Error(`@cgv/core readArenaColumns: ${message}`);
  }
  return { pointer, length: low };
}

function copyF32(handle: number, kind: number): Float32Array {
  const span = columnSpan(handle, kind);
  if (!span || !wasm) return new Float32Array(0);
  const copy = new Float32Array(span.length / 4);
  copy.set(new Float32Array(wasm.memory.buffer, span.pointer, copy.length));
  wasm.cgv_free_aligned(span.pointer, span.length);
  return copy;
}

function copyU32(handle: number, kind: number): Uint32Array {
  const span = columnSpan(handle, kind);
  if (!span || !wasm) return new Uint32Array(0);
  const copy = new Uint32Array(span.length / 4);
  copy.set(new Uint32Array(wasm.memory.buffer, span.pointer, copy.length));
  wasm.cgv_free_aligned(span.pointer, span.length);
  return copy;
}

function copyU8(handle: number, kind: number): Uint8Array {
  const span = columnSpan(handle, kind);
  if (!span || !wasm) return new Uint8Array(0);
  const copy = new Uint8Array(span.length);
  copy.set(new Uint8Array(wasm.memory.buffer, span.pointer, copy.length));
  wasm.cgv_free_aligned(span.pointer, span.length);
  return copy;
}

/**
 * Copies the arena's flat columns out of wasm memory.
 * `x`, `y`, and `size` are float32; `color` and `index` are uint32; `shape` and `flags` are uint8.
 * Call this after `resolveArena` or `stepLayout`. The copy is independent of later arena updates.
 * Throws when the handle is not an open arena, or when the arena has no columns yet: before
 * its first `resolveArena`, or after a delta changed its node set and before the next resolve,
 * step, or pin. A step or pin repaints with the spec and theme of the last `resolveArena`.
 */
export function readArenaColumns(handle: number): ArenaColumnBuffers {
  return {
    x: copyF32(handle, 0),
    y: copyF32(handle, 1),
    size: copyF32(handle, 2),
    color: copyU32(handle, 3),
    index: copyU32(handle, 4),
    shape: copyU8(handle, 5),
    flags: copyU8(handle, 6),
  };
}
