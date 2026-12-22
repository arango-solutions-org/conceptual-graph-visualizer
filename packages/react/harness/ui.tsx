// Pieces both harness pages use.

import type { ThemeMode } from "@cgv/core";

export const PAGE: Record<ThemeMode, { background: string; panel: string; text: string; border: string }> = {
  dark: { background: "#0f172a", panel: "#111c33", text: "#e2e8f0", border: "#334155" },
  arangoDark: { background: "#020618", panel: "#0f172b", text: "#f8fafc", border: "#1d293d" },
  arango: { background: "#ffffff", panel: "#f8fafc", text: "#1d293d", border: "#e2e8f0" },
  light: { background: "#f8fafc", panel: "#ffffff", text: "#1e293b", border: "#cbd5e1" },
};

export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void }) {
  return (
    <label style={{ display: "block", margin: "8px 0" }}>
      <div style={{ fontSize: "0.85em", opacity: 0.7 }}>{label}</div>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)} style={{ width: "100%" }}>
        {options.map((o) => <option key={o}>{o}</option>)}
      </select>
    </label>
  );
}
