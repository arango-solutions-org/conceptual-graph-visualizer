// Every icon on one WebGL texture, for the node program: white lines on nothing, 16 to a row, in the
// order of ICON_NAMES. The program takes only how much of a pixel is covered, and picks the colour.

import { ICONS, ICON_NAMES } from "./icons.js";

export const ICONS_PER_ROW = 16;
/** In pixels. The whole is a power of two each way, as WebGL 1 asks of a texture with smaller copies. */
const CELL = 64;
/** Of an icon that is 24 wide. */
export const ICON_LINE = 2;

let sheet: HTMLCanvasElement | null = null;

function drawSheet(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = ICONS_PER_ROW * CELL;
  const context = canvas.getContext("2d")!;
  context.strokeStyle = "#ffffff";
  context.lineWidth = ICON_LINE;
  context.lineCap = context.lineJoin = "round";
  ICON_NAMES.forEach((name, i) => {
    const scale = CELL / 24;
    context.setTransform(scale, 0, 0, scale, (i % ICONS_PER_ROW) * CELL, Math.floor(i / ICONS_PER_ROW) * CELL);
    context.stroke(new Path2D(ICONS[name]!));
  });
  return canvas;
}

export function iconTexture(gl: WebGLRenderingContext): WebGLTexture | null {
  sheet ??= drawSheet();
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.generateMipmap(gl.TEXTURE_2D);
  return texture;
}
