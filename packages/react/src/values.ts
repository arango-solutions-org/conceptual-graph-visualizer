/** A value of a property as text, with a word if it was not read in full. */
export function valueText(value: unknown, state?: string): string {
  if (state === "partial") return `${valueText(value)} (incomplete)`;
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return JSON.stringify(value) ?? "";
}
