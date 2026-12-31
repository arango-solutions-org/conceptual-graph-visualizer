// The colours of what surrounds the graph and is not part of it: label text, the hover box, the
// context menu, the detail panel, the status banner, and the marks for a selected and a pinned node.
// Kept apart from anything that loads sigma, so all but the canvas can be rendered without WebGL.

import type { SparqlPart, ThemeMode } from "@cgv/core";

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
  /** Less important text in the detail panel, and the lines between its rows. */
  quiet: string;
  line: string;
  /** The parts of a query. */
  code: Record<NonNullable<SparqlPart["kind"]>, string>;
  /** The banner's notices, by how serious they are. */
  status: Record<"error" | "warning" | "info", { text: string; background: string; border: string }>;
}

const MENU_SHADOW = "0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1)";

export const CHROME: Record<ThemeMode, Chrome> = {
  light: {
    background: "#f8fafc", label: "#1e293b", edgeLabel: "#475569",
    hoverBox: "#ffffff", hoverShadow: "rgba(15, 23, 42, 0.45)", selected: "#1e293b",
    menuBorder: "rgba(15, 23, 42, 0.1)", menuActive: "#e2e8f0", menuActiveText: "#1e293b", menuShadow: MENU_SHADOW,
    quiet: "#45556c", line: "#e2e8f0",
    code: { keyword: "#e7000b", variable: "#155dfc", name: "#7f22fe", value: "#00598a", comment: "#62748e" },
    status: {
      error: { text: "#9f0712", background: "rgba(251, 44, 54, 0.05)", border: "rgba(251, 44, 54, 0.3)" },
      warning: { text: "#ca3500", background: "#fff7ed", border: "#ffd6a7" },
      info: { text: "#1e293b", background: "rgba(241, 245, 249, 0.5)", border: "#45556c" },
    },
  },
  dark: {
    background: "#0f172a", label: "#e2e8f0", edgeLabel: "#94a3b8",
    hoverBox: "#1e293b", hoverShadow: "rgba(0, 0, 0, 0.8)", selected: "#e2e8f0",
    menuBorder: "rgba(248, 250, 252, 0.1)", menuActive: "#334155", menuActiveText: "#e2e8f0", menuShadow: MENU_SHADOW,
    quiet: "#90a1b9", line: "rgba(255, 255, 255, 0.1)",
    code: { keyword: "#ff6467", variable: "#8ec5ff", name: "#c4b4ff", value: "#74d4ff", comment: "#90a1b9" },
    status: {
      error: { text: "#ffa2a2", background: "rgba(255, 100, 103, 0.05)", border: "rgba(255, 100, 103, 0.3)" },
      warning: { text: "#ff8904", background: "rgba(255, 137, 4, 0.1)", border: "rgba(255, 137, 4, 0.3)" },
      info: { text: "#e2e8f0", background: "rgba(29, 41, 61, 0.5)", border: "#90a1b9" },
    },
  },
  // From the Arango design tokens: background, foreground, muted-foreground, popover, primary,
  // popover-ring, accent, accent-foreground, elevation-popover, muted-foreground-on-card, border,
  // the syntax colors, and the Alert component's variants.
  arango: {
    background: "#ffffff", label: "#1d293d", edgeLabel: "#62748e",
    hoverBox: "#ffffff", hoverShadow: "rgba(2, 6, 24, 0.25)", selected: "#00576e",
    menuBorder: "rgba(2, 6, 24, 0.1)", menuActive: "#eefbd5", menuActiveText: "#1d293d", menuShadow: MENU_SHADOW,
    quiet: "#45556c", line: "#e2e8f0",
    code: { keyword: "#e7000b", variable: "#155dfc", name: "#7f22fe", value: "#00598a", comment: "#62748e" },
    status: {
      error: { text: "#9f0712", background: "rgba(251, 44, 54, 0.05)", border: "rgba(251, 44, 54, 0.3)" },
      warning: { text: "#ca3500", background: "#fff7ed", border: "#ffd6a7" },
      info: { text: "#1d293d", background: "rgba(241, 245, 249, 0.5)", border: "#45556c" },
    },
  },
  arangoDark: {
    background: "#020618", label: "#f8fafc", edgeLabel: "#90a1b9",
    hoverBox: "#0f172b", hoverShadow: "rgba(0, 0, 0, 0.8)", selected: "#befe99",
    menuBorder: "rgba(248, 250, 252, 0.1)", menuActive: "#befe99", menuActiveText: "#1b4b54", menuShadow: MENU_SHADOW,
    quiet: "#90a1b9", line: "rgba(255, 255, 255, 0.1)",
    code: { keyword: "#ff6467", variable: "#8ec5ff", name: "#c4b4ff", value: "#74d4ff", comment: "#90a1b9" },
    status: {
      error: { text: "#ffa2a2", background: "rgba(255, 100, 103, 0.05)", border: "rgba(255, 100, 103, 0.3)" },
      warning: { text: "#ff8904", background: "rgba(255, 137, 4, 0.1)", border: "rgba(255, 137, 4, 0.3)" },
      info: { text: "#f8fafc", background: "rgba(29, 41, 61, 0.5)", border: "#90a1b9" },
    },
  },
};
