// The box behind a hovered node's label. Sigma's own is always white, which hides a light label
// on a dark canvas, so this one takes its colours from the theme. It shows the whole label;
// labels on the canvas are cut short. Under it are the properties that the node's class shows
// on hover, as the core resolved them.

import type { ThemeMode } from "@cgv/core";
import type { NodeHoverDrawingFunction } from "sigma/rendering";

import { CHROME } from "./chrome.js";
import type { EdgeAttributes, NodeAttributes } from "./graph.js";
import { shorten } from "./labels.js";
import { valueText } from "./values.js";

const PADDING_X = 8;
const HEIGHT = 26;
const ROW = 20;
const GAP = 12;
const RADIUS = 6;
/** More than these would cover the graph around the node. The detail panel has them all. */
const MOST = 8;

export type HoverRow = readonly [name: string, value: string];

/** The rows under the label: each property by its name, and how many more there are. */
export function hoverRows(info: Record<string, unknown> | undefined, nameOf: (property: string) => string): HoverRow[] {
  const rows = Object.entries(info ?? {})
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([property, value]): HoverRow => [shorten(nameOf(property)), shorten(valueText(value))]);
  return rows.length <= MOST ? rows : [...rows.slice(0, MOST - 1), [`${rows.length - MOST + 1} more`, ""]];
}

export function drawNodeHover(theme: ThemeMode, nameOf: (property: string) => string): NodeHoverDrawingFunction<NodeAttributes, EdgeAttributes> {
  const chrome = CHROME[theme];
  return (context, data, settings) => {
    const rows = hoverRows((data as Partial<NodeAttributes>).hoverInfo, nameOf);
    if (typeof data.label !== "string" && rows.length === 0) return;
    const label = data.label ?? "";
    context.font = `${settings.labelWeight} ${settings.labelSize}px ${settings.labelFont}`;
    const names = Math.max(0, ...rows.map(([name]) => context.measureText(name).width));
    const values = Math.max(0, ...rows.map(([, value]) => context.measureText(value).width));
    const width = Math.max(context.measureText(label).width, rows.length > 0 ? names + GAP + values : 0) + 2 * PADDING_X;
    const height = HEIGHT + (rows.length > 0 ? rows.length * ROW + 4 : 0);
    // The shapes reach a little past a circle of the node's size.
    const gap = data.size * 1.3 + 4;
    const { clientWidth, clientHeight } = context.canvas;
    // On the other side of the node, or higher up, if it would leave the canvas.
    const right = data.x + gap;
    const x = right + width > clientWidth && data.x - gap - width >= 0 ? data.x - gap - width : right;
    const y = Math.max(0, Math.min(data.y - HEIGHT / 2, clientHeight - height));
    context.save();
    context.shadowBlur = 8;
    context.shadowOffsetY = 2;
    context.shadowColor = chrome.hoverShadow;
    context.fillStyle = chrome.hoverBox;
    context.beginPath();
    context.roundRect(x, y, width, height, RADIUS);
    context.fill();
    context.restore();
    context.textAlign = "left";
    context.textBaseline = "middle";
    context.fillStyle = chrome.label;
    context.fillText(label, x + PADDING_X, y + HEIGHT / 2 + 0.5);
    rows.forEach(([name, value], i) => {
      const middle = y + HEIGHT + i * ROW + ROW / 2 + 0.5;
      context.fillStyle = chrome.quiet;
      context.fillText(name, x + PADDING_X, middle);
      context.fillStyle = chrome.label;
      context.fillText(value, x + PADDING_X + names + GAP, middle);
    });
  };
}
