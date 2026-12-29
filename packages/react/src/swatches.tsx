// How a class and a relationship look, drawn small: in the legend, and in its editor.

import type { Arrow, LineStyle, NodeShape } from "@cgv/core";

import { inkOn } from "./color.js";
import { ICONS } from "./icons.js";

const SHAPE_PATHS: Record<NodeShape, string> = {
  circle: "M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13Z",
  square: "M2.5 2.5h11v11h-11Z",
  diamond: "M8 1l7 7l-7 7l-7-7Z",
  hexagon: "M4.5 2h7l3.5 6l-3.5 6h-7l-3.5-6Z",
  triangle: "M8 1.5l6.9 12h-13.8Z",
};

/** A class's shape, colours and icon, as the canvas draws them. With an icon it is larger, to be read. */
export function ShapeSwatch({ shape, color, borderColor, opacity, icon }: { shape: NodeShape; color: string; borderColor: string; opacity: number; icon?: string | null }) {
  const drawing = icon && Object.hasOwn(ICONS, icon) ? ICONS[icon] : undefined;
  const size = drawing ? 24 : 16;
  const place = shape === "triangle" ? "translate(5 6.5) scale(0.25)" : "translate(3.5 3.5) scale(0.375)";
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden style={{ flex: "none" }}>
      <g opacity={opacity}>
        <path d={SHAPE_PATHS[shape] ?? SHAPE_PATHS.circle} fill={color} stroke={borderColor} strokeWidth={drawing ? 1 : 1.5} />
        {drawing && <path d={drawing} transform={place} fill="none" stroke={inkOn(color)} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
      </g>
    </svg>
  );
}

const DASHES: Record<LineStyle, string | undefined> = { solid: undefined, dashed: "5 3", dotted: "1.5 3" };

/** A relationship's line, as the canvas draws it: from the source on the left. Without `arrow`, only the line. */
export function LineSwatch({ color, width, lineStyle, opacity, arrow = "none" }: { color: string; width: number; lineStyle: LineStyle; opacity: number; arrow?: Arrow }) {
  const [source, target] = [arrow === "source" || arrow === "both", arrow === "target" || arrow === "both"];
  return (
    <svg width="24" height="16" viewBox="0 0 24 16" aria-hidden style={{ flex: "none" }}>
      <g opacity={opacity}>
        <line x1={source ? 6 : 1} y1="8" x2={target ? 18 : 23} y2="8" stroke={color} strokeWidth={Math.min(Math.max(width, 1), 6)}
          strokeDasharray={DASHES[lineStyle]} strokeLinecap={arrow === "none" ? "round" : "butt"} />
        {target && <path d="M17 4l7 4l-7 4Z" fill={color} />}
        {source && <path d="M7 4l-7 4l7 4Z" fill={color} />}
      </g>
    </svg>
  );
}
