// Loading the core. Outside Node, @cgv/core has to be given its WebAssembly module before
// anything can be resolved. A host calls `loadCore` once; the hooks here wait for it.

import { init, isReady } from "@cgv/core";
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();

/**
 * Loads the core: pass the bytes of `cgv_core.wasm` or a `fetch` of it. Call it once, anywhere,
 * before or after the components mount; they draw as soon as it has resolved. Calling it
 * again does nothing.
 */
export async function loadCore(source: Parameters<typeof init>[0]): Promise<void> {
  await init(source);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True once the core is loaded. Re-renders the component when `loadCore` resolves. */
export function useCoreReady(): boolean {
  return useSyncExternalStore(subscribe, isReady, isReady);
}
