// One resolve, shared by the canvas and the legend.
//
// The graph is opened once inside the core (a session) when the view or the ontology changes.
// After that a change of spec or theme sends only the spec and repaints: nodes keep their
// places unless the spec's own layout changed.

import { GraphSession, type DisplaySpec, type GraphView, type OntologyModel, type ThemeMode } from "@cgv/core";
import { useEffect, useMemo, useState } from "react";

import { useCoreReady } from "./core.js";
import type { ResolvedGraph } from "./graph.js";

export interface ConceptualGraphInput {
  /** Keep the same object between renders unless the data changed: a new object reopens the graph. */
  view: GraphView;
  /** Likewise: a new object reopens the graph. */
  ontology: OntologyModel;
  /** A new object repaints. */
  spec: DisplaySpec;
  /** Overrides the spec's own theme. */
  theme?: ThemeMode;
}

export interface ConceptualGraph {
  /** What to draw, or null while the core is loading or after an error. */
  graph: ResolvedGraph | null;
  /** True until the core is loaded and the graph is open. */
  loading: boolean;
  /** What the core refused, for example a spec naming a layout it does not have. */
  error: Error | null;
}

const asError = (thrown: unknown): Error => (thrown instanceof Error ? thrown : new Error(String(thrown)));

export function useConceptualGraph({ view, ontology, spec, theme }: ConceptualGraphInput): ConceptualGraph {
  const ready = useCoreReady();
  const [opened, setOpened] = useState<{ session: GraphSession | null; error: Error | null }>({
    session: null,
    error: null,
  });

  useEffect(() => {
    if (!ready) return;
    let session: GraphSession;
    try {
      session = new GraphSession(view, ontology);
    } catch (thrown) {
      setOpened({ session: null, error: asError(thrown) });
      return;
    }
    setOpened({ session, error: null });
    // The core keeps the graph until it is closed, so close it when it is replaced or unmounted.
    return () => session.close();
  }, [ready, view, ontology]);

  return useMemo(() => {
    const { session, error } = opened;
    if (error) return { graph: null, loading: false, error };
    if (!session) return { graph: null, loading: true, error: null };
    try {
      const columns = session.resolveColumns(spec, { theme });
      return { graph: { view: session.view, order: session, columns }, loading: false, error: null };
    } catch (thrown) {
      return { graph: null, loading: false, error: asError(thrown) };
    }
  }, [opened, spec, theme]);
}
