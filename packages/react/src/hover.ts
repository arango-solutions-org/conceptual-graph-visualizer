// The box behind a hovered node's label. Sigma's own is always white, which hides a light label
// on a dark canvas, so this one takes its colours from the theme. It shows the whole label;
// labels on the canvas are cut short.

import type { ThemeMode } from "@cgv/core";
import type { NodeHoverDrawingFunction } from "sigma/rendering";

import { CHROME } from "./chrome.js";
import type { EdgeAttributes, NodeAttributes } from "./graph.js";

const PADDING_X = 8;
const HEIGHT = 26;
const RADIUS = 6;

export function drawNodeHover(theme: ThemeMode): NodeHoverDrawingFunction<NodeAttributes, EdgeAttributes> {
  const chrome = CHROME[theme];
  return (context, data, settings) => {
    if (typeof data.label !== "string") return;
    context.font = `${settings.labelWeight} ${settings.labelSize}px ${settings.labelFont}`;
    const width = context.measureText(data.label).width + 2 * PADDING_X;
    // The shapes reach a little past a circle of the node's size.
    const x = data.x + data.size * 1.3 + 4;
    const y = data.y - HEIGHT / 2;
    context.save();
    context.shadowBlur = 8;
    context.shadowOffsetY = 2;
    context.shadowColor = chrome.hoverShadow;
    context.fillStyle = chrome.hoverBox;
    context.beginPath();
    context.roundRect(x, y, width, HEIGHT, RADIUS);
    context.fill();
    context.restore();
    context.fillStyle = chrome.label;
    context.textAlign = "left";
    context.textBaseline = "middle";
    context.fillText(data.label, x + PADDING_X, data.y + 0.5);
  };
}
