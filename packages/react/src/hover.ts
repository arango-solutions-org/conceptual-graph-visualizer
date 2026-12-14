// The box sigma draws behind a hovered node's label. Sigma's own is always white, which hides
// a light label on a dark canvas, so this one takes its colours from the theme. The geometry
// is sigma's drawDiscNodeHover.

import type { ThemeMode } from "@cgv/core";
import { drawDiscNodeLabel, type NodeHoverDrawingFunction } from "sigma/rendering";

import { CHROME } from "./chrome.js";

export function drawNodeHover(theme: ThemeMode): NodeHoverDrawingFunction {
  const chrome = CHROME[theme];
  return (context, data, settings) => {
    const size = settings.labelSize;
    context.font = `${settings.labelWeight} ${size}px ${settings.labelFont}`;
    context.fillStyle = chrome.hoverBox;
    context.shadowOffsetX = 0;
    context.shadowOffsetY = 0;
    context.shadowBlur = 8;
    context.shadowColor = chrome.hoverShadow;

    const PADDING = 2;
    // The shapes reach a little past a circle of the node's size.
    const radius = Math.max(data.size * 1.3, size / 2) + PADDING;
    context.beginPath();
    if (typeof data.label === "string") {
      const boxWidth = Math.round(context.measureText(data.label).width + 5);
      const boxHeight = Math.round(size + 2 * PADDING);
      const angle = Math.asin(boxHeight / 2 / radius);
      const xDelta = Math.sqrt(Math.abs(radius ** 2 - (boxHeight / 2) ** 2));
      context.moveTo(data.x + xDelta, data.y + boxHeight / 2);
      context.lineTo(data.x + radius + boxWidth, data.y + boxHeight / 2);
      context.lineTo(data.x + radius + boxWidth, data.y - boxHeight / 2);
      context.lineTo(data.x + xDelta, data.y - boxHeight / 2);
      context.arc(data.x, data.y, radius, angle, -angle);
    } else {
      context.arc(data.x, data.y, radius, 0, Math.PI * 2);
    }
    context.closePath();
    context.fill();
    context.shadowBlur = 0;

    drawDiscNodeLabel(context, { ...data, size: data.size * 1.3 }, settings);
  };
}
