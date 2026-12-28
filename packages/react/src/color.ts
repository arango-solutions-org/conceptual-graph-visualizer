// Colours as sigma needs them. Sigma blends with premultiplied alpha, so a colour that is
// partly transparent has to arrive with its red, green and blue already multiplied by the
// opacity, or it is drawn brighter than it should be.

import { colorToArray, HTML_COLORS } from "sigma/utils";

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const PREMULTIPLIED = /^rgba\((\d+),(\d+),(\d+),([\d.e-]+)\)$/;

/**
 * A resolved colour at a resolved opacity, ready for sigma. Fully opaque colours pass through
 * unchanged. A colour that is not `#rgb` or `#rrggbb` cannot be premultiplied here and is
 * passed through as it is, at full opacity.
 */
export function paintColor(color: string, opacity: number): string {
  if (opacity >= 1 || !HEX.test(color)) return color;
  const hex = color.length === 4 ? [...color.slice(1)].map((c) => c + c).join("") : color.slice(1);
  const a = Math.max(0, opacity);
  const channel = (at: number) => Math.round(parseInt(hex.slice(at, at + 2), 16) * a);
  return `rgba(${channel(0)},${channel(2)},${channel(4)},${a})`;
}

const RGB = /^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(,\s*[\d.]+\s*)?\)$/;

/**
 * Black or white, whichever stands out more from a colour. The canvas and the legend both ask it.
 * `currentColor` for one that sigma does not read, such as "transparent". It draws those black.
 */
export function inkOn(color: string): string {
  if (!HEX.test(color) && !RGB.test(color) && !Object.hasOwn(HTML_COLORS, color)) return "currentColor";
  const [r, g, b] = colorToArray(color).map((channel) => (channel / 255) ** 2.2) as [number, number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#ffffff";
}

/** A colour from `paintColor`, at a fraction of the opacity it already has. */
export function fadeColor(painted: string, amount: number): string {
  const parts = PREMULTIPLIED.exec(painted);
  if (!parts) return paintColor(painted, amount);
  const [r, g, b] = [parts[1], parts[2], parts[3]].map((c) => Math.round(Number(c) * amount));
  return `rgba(${r},${g},${b},${Number(parts[4]) * amount})`;
}
