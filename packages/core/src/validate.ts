/**
 * Spec validator.
 * The rules live in the Rust core; this is the typed call.
 */

import { type OntologyModel } from "./ontology.js";
import { call } from "./wasm.js";

export interface ValidationDiagnostic {
  /** RFC 6901 JSON Pointer path to the offending field, e.g. "/styles/rules/0/when/op". */
  path: string;
  code: string;
  message: string;
  suggestion?: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationDiagnostic[];
  warnings: ValidationDiagnostic[];
}

/**
 * Validates a DisplaySpec against the spec schema, and against an OntologyModel when one is
 * given. Diagnostics are sorted by path, then code, then message.
 */
export function validateSpec(spec: unknown, ontology?: OntologyModel): ValidationResult {
  return call("validateSpec", { spec: spec ?? null, ontology });
}
