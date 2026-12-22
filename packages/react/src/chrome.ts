// The colours of what surrounds the graph and is not part of it: label text, the hover box, and
// the marks for a selected and a pinned node. Kept apart from anything that loads sigma, so the
// legend can be rendered without WebGL.

import type { ThemeMode } from "@cgv/core";

export interface Chrome {
  /** The page the theme is made for. Drawn around label text, so a line behind it does not cross it. */
  background: string;
  label: string;
  edgeLabel: string;
  hoverBox: string;
  hoverShadow: string;
  /** The ring around the selected node. */
  selected: string;
}

export const CHROME: Record<ThemeMode, Chrome> = {
  light: {
    background: "#f8fafc", label: "#1e293b", edgeLabel: "#475569",
    hoverBox: "#ffffff", hoverShadow: "rgba(15, 23, 42, 0.45)", selected: "#1e293b",
  },
  dark: {
    background: "#0f172a", label: "#e2e8f0", edgeLabel: "#94a3b8",
    hoverBox: "#1e293b", hoverShadow: "rgba(0, 0, 0, 0.8)", selected: "#e2e8f0",
  },
  // From the Arango design tokens: background, foreground, muted-foreground, popover, primary.
  arango: {
    background: "#ffffff", label: "#1d293d", edgeLabel: "#62748e",
    hoverBox: "#ffffff", hoverShadow: "rgba(2, 6, 24, 0.25)", selected: "#00576e",
  },
  arangoDark: {
    background: "#020618", label: "#f8fafc", edgeLabel: "#90a1b9",
    hoverBox: "#0f172b", hoverShadow: "rgba(0, 0, 0, 0.8)", selected: "#befe99",
  },
};
