// How a class and a relationship look, drawn small: in the legend, and in its editor.

import type { Arrow, LineStyle, NodeShape } from "@cgv/core";

import { inkOn } from "./color.js";
import { ICONS } from "./icons.js";

const SHAPE_PATHS: Record<NodeShape, string> = {
  circle: "M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13Z",
  square: "M4.3 2.3h7.4a2 2 0 0 1 2 2v7.4a2 2 0 0 1-2 2h-7.4a2 2 0 0 1-2-2v-7.4a2 2 0 0 1 2-2Z",
  diamond: "M6.9 1.8a1.6 1.6 0 0 1 2.2 0l5.1 5.1a1.6 1.6 0 0 1 0 2.2l-5.1 5.1a1.6 1.6 0 0 1-2.2 0l-5.1-5.1a1.6 1.6 0 0 1 0-2.2Z",
  hexagon: "M5.6 2h4.8a1.6 1.6 0 0 1 1.4.8l2.5 4.4a1.6 1.6 0 0 1 0 1.6l-2.5 4.4a1.6 1.6 0 0 1-1.4.8h-4.8a1.6 1.6 0 0 1-1.4-.8l-2.5-4.4a1.6 1.6 0 0 1 0-1.6l2.5-4.4a1.6 1.6 0 0 1 1.4-.8Z",
  triangle: "M6.6 2.7a1.6 1.6 0 0 1 2.8 0l5 8.6a1.6 1.6 0 0 1-1.4 2.4h-10a1.6 1.6 0 0 1-1.4-2.4Z",
};

/** A class's shape, colours and icon, as the canvas draws them. With an icon it is larger, to be read. */
export function ShapeSwatch({ shape, color, borderColor, opacity, icon }: { shape: NodeShape; color: string; borderColor: string; opacity: number; icon?: string | null }) {
  const drawing = icon && Object.hasOwn(ICONS, icon) ? ICONS[icon] : undefined;
  const size = drawing ? 24 : 16;
  const place = shape === "triangle" ? "translate(5 6.5) scale(0.25)" : "translate(3.5 3.5) scale(0.375)";
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden style={{ flex: "none" }}>
      <g opacity={opacity}>
        <path d={SHAPE_PATHS[shape] ?? SHAPE_PATHS.circle} fill={color} stroke={borderColor} strokeWidth={drawing ? 0.7 : 1.1} />
        {drawing && <path d={drawing} transform={place} fill="none" stroke={inkOn(color)} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
      </g>
    </svg>
  );
}

/** Round ends add the width of the line to each dash, and take it from the gap. */
const DASHES: Record<LineStyle, (width: number) => string | undefined> = {
  solid: () => undefined,
  dashed: (width) => `${Math.max(5 - width, 0.1)} ${width + 3}`,
  dotted: (width) => `0.1 ${width + 2.5}`,
};

/** A relationship's line, as the canvas draws it: from the source on the left. Without `arrow`, only the line. */
export function LineSwatch({ color, width, lineStyle, opacity, arrow = "none" }: { color: string; width: number; lineStyle: LineStyle; opacity: number; arrow?: Arrow }) {
  const drawn = Math.min(Math.max(width, 1), 6);
  const [source, target] = [arrow === "source" || arrow === "both", arrow === "target" || arrow === "both"];
  return (
    <svg width="24" height="16" viewBox="0 0 24 16" aria-hidden style={{ flex: "none" }}>
      <g opacity={opacity}>
        <line x1={source ? 6 : 1} y1="8" x2={target ? 18 : 23} y2="8" stroke={color} strokeWidth={drawn}
          strokeDasharray={DASHES[lineStyle](drawn)} strokeLinecap={arrow === "none" || lineStyle !== "solid" ? "round" : "butt"} />
        {target && <path d="M17 4l7 4l-7 4Z" fill={color} />}
        {source && <path d="M7 4l-7 4l7 4Z" fill={color} />}
      </g>
    </svg>
  );
}
