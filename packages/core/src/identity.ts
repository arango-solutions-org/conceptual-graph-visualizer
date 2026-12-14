/**
 * Conceptual identity: the ids nodes and edges carry, minted the same way on
 * every surface. The rules live in the Rust core; these are the typed calls.
 */

import { type OntologyModel } from "./ontology.js";
import { type IdentityKind } from "./view.js";
import { call } from "./wasm.js";

/** The root of a class's subclass chain; with several roots, the smallest IRI. */
export function findRootClass(ontology: Pick<OntologyModel, "subClassEdges">, classIri: string): string {
  return call("findRootClass", { subClassEdges: ontology.subClassEdges, classIri });
}

/**
 * Mints a node id from its root class and identity key values. The id is canonical when
 * every declared key has a value; otherwise it is ephemeral and says so.
 */
export function mintConceptualId(
  rootClass: string,
  identityKeys: readonly string[],
  attributes: Record<string, unknown>,
  options: { tenantId?: string; ephemeralSeed?: string } = {}
): { id: string; identityKind: IdentityKind } {
  return call("mintConceptualId", { rootClass, identityKeys, attributes, ...options });
}

/** Mints an edge id from its property and endpoint ids. */
export function mintConceptualEdgeId(
  propertyIri: string,
  sourceId: string,
  targetId: string,
  discriminator?: string
): string {
  return call("mintConceptualEdgeId", { propertyIri, sourceId, targetId, discriminator });
}
