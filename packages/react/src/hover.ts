// The box behind a hovered node's label. Sigma's own is always white, which hides a light label
// on a dark canvas, so this one takes its colours from the theme. It shows the whole label;
// labels on the canvas are cut short. Under it are the properties that the node's class shows
// on hover, as the core resolved them.

import type { HoverRow, ThemeMode } from "@cgv/core";
import type { NodeHoverDrawingFunction } from "sigma/rendering";
import type { Settings } from "sigma/settings";

import { CHROME } from "./chrome.js";
import type { EdgeAttributes, NodeAttributes } from "./graph.js";
import { shorten, type Box } from "./labels.js";
import { valueText } from "./values.js";

const PADDING_X = 8;
const HEIGHT = 26;
const ROW = 20;
const GAP = 12;
const RADIUS = 6;
/** More than these would cover the graph around the node. The detail panel has them all. */
const MOST = 8;

export type NamedRow = readonly [name: string, value: string];

/** The rows under the label: each property by its name, and how many more there are. */
export function hoverRows(info: readonly HoverRow[] | undefined, nameOf: (property: string) => string): NamedRow[] {
  const rows = (info ?? []).map(({ property, value, state }): NamedRow => {
    const text = valueText(value);
    // Cut before the word that says it is incomplete, which has to stay.
    return [shorten(nameOf(property)), state ? valueText(shorten(text), state) : shorten(text)];
  });
  return rows.length <= MOST ? rows : [...rows.slice(0, MOST - 1), [`${rows.length - MOST + 1} more`, ""]];
}

interface Tag {
  label: string;
  rows: NamedRow[];
  /** Where the values start, from the left of the box. */
  values: number;
  box: Box;
}

/** What is shown for a node under the pointer, and where; null if there is nothing to show. */
export function hoverTag(
  context: CanvasRenderingContext2D,
  data: { x: number; y: number; size: number; label?: string | null; hoverInfo?: readonly HoverRow[] },
  settings: Pick<Settings, "labelWeight" | "labelSize" | "labelFont">,
  nameOf: (property: string) => string,
): Tag | null {
  const rows = hoverRows(data.hoverInfo, nameOf);
  if (typeof data.label !== "string" && rows.length === 0) return null;
  const label = data.label ?? "";
  context.font = `${settings.labelWeight} ${settings.labelSize}px ${settings.labelFont}`;
  const widest = (texts: string[]) => Math.max(0, ...texts.map((text) => context.measureText(text).width));
  const values = PADDING_X + widest(rows.map(([name]) => name)) + GAP;
  const inner = Math.max(PADDING_X + widest([label]), rows.length > 0 ? values + widest(rows.map(([, value]) => value)) : 0);
  const { clientWidth, clientHeight } = context.canvas;
  const width = Math.min(inner + PADDING_X, clientWidth);
  const height = HEIGHT + (rows.length > 0 ? rows.length * ROW + 4 : 0);
  // The shapes reach a little past a circle of the node's size.
  const gap = data.size * 1.3 + 4;
  const within = (at: number, size: number, room: number) => Math.max(0, Math.min(at, room - size));
  const [right, left] = [data.x + gap, data.x - gap - width];
  const beside = right + width <= clientWidth ? right : left >= 0 ? left : null;
  // Without room on either side it goes below the node, or above it: the node is drawn over it.
  const below = data.y + gap + height <= clientHeight ? data.y + gap : data.y - gap - height;
  const x = beside ?? within(right, width, clientWidth);
  const y = within(beside === null ? below : data.y - HEIGHT / 2, height, clientHeight);
  return { label, rows, values, box: { x, y, width, height } };
}

export function drawNodeHover(theme: ThemeMode, nameOf: (property: string) => string): NodeHoverDrawingFunction<NodeAttributes, EdgeAttributes> {
  const chrome = CHROME[theme];
  return (context, data, settings) => {
    const tag = hoverTag(context, data as Parameters<typeof hoverTag>[1], settings, nameOf);
    if (!tag) return;
    const { label, rows, values, box: { x, y, width, height } } = tag;
    /** Text that starts here is made narrower if it would leave the box. */
    const write = (text: string, from: number, middle: number) => context.fillText(text, x + from, middle, width - from - PADDING_X);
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
    write(label, PADDING_X, y + HEIGHT / 2 + 0.5);
    rows.forEach(([name, value], i) => {
      const middle = y + HEIGHT + i * ROW + ROW / 2 + 0.5;
      context.fillStyle = chrome.quiet;
      write(name, PADDING_X, middle);
      context.fillStyle = chrome.label;
      write(value, values, middle);
    });
  };
}
