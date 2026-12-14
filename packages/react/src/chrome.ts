// The colours of what surrounds the graph and is not part of it: label text and the hover box.
// Kept apart from anything that loads sigma, so the legend can be rendered without WebGL.

import type { ThemeMode } from "@cgv/core";

export const CHROME: Record<ThemeMode, { label: string; hoverBox: string; hoverShadow: string; edgeLabel: string }> = {
  light: { label: "#1e293b", hoverBox: "#ffffff", hoverShadow: "rgba(15, 23, 42, 0.45)", edgeLabel: "#475569" },
  dark: { label: "#e2e8f0", hoverBox: "#1e293b", hoverShadow: "rgba(0, 0, 0, 0.8)", edgeLabel: "#94a3b8" },
};
