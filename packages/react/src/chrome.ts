// The colours of what surrounds the graph and is not part of it: label text, the hover box, the
// context menu, and the marks for a selected and a pinned node. Kept apart from anything that loads sigma, so the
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
  menuBorder: string;
  /** Behind the menu's command under the pointer. */
  menuActive: string;
  menuActiveText: string;
  menuShadow: string;
}

const MENU_SHADOW = "0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1)";

export const CHROME: Record<ThemeMode, Chrome> = {
  light: {
    background: "#f8fafc", label: "#1e293b", edgeLabel: "#475569",
    hoverBox: "#ffffff", hoverShadow: "rgba(15, 23, 42, 0.45)", selected: "#1e293b",
    menuBorder: "rgba(15, 23, 42, 0.1)", menuActive: "#e2e8f0", menuActiveText: "#1e293b", menuShadow: MENU_SHADOW,
  },
  dark: {
    background: "#0f172a", label: "#e2e8f0", edgeLabel: "#94a3b8",
    hoverBox: "#1e293b", hoverShadow: "rgba(0, 0, 0, 0.8)", selected: "#e2e8f0",
    menuBorder: "rgba(248, 250, 252, 0.1)", menuActive: "#334155", menuActiveText: "#e2e8f0", menuShadow: MENU_SHADOW,
  },
  // From the Arango design tokens: background, foreground, muted-foreground, popover, primary,
  // popover-ring, accent, accent-foreground, elevation-popover.
  arango: {
    background: "#ffffff", label: "#1d293d", edgeLabel: "#62748e",
    hoverBox: "#ffffff", hoverShadow: "rgba(2, 6, 24, 0.25)", selected: "#00576e",
    menuBorder: "rgba(2, 6, 24, 0.1)", menuActive: "#eefbd5", menuActiveText: "#1d293d", menuShadow: MENU_SHADOW,
  },
  arangoDark: {
    background: "#020618", label: "#f8fafc", edgeLabel: "#90a1b9",
    hoverBox: "#0f172b", hoverShadow: "rgba(0, 0, 0, 0.8)", selected: "#befe99",
    menuBorder: "rgba(248, 250, 252, 0.1)", menuActive: "#befe99", menuActiveText: "#1b4b54", menuShadow: MENU_SHADOW,
  },
};
