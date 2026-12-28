// A sigma node program that draws the five shapes the resolver can name, each with a border.
// Sigma ships only a circle. Shape matters here: a class has a colour and a shape, so that
// colour is never the only thing telling two classes apart.
//
// Modelled on sigma's own node-circle program: one triangle per node, large enough to hold
// the shape, and a fragment shader that keeps the pixels inside it. `a_shape` is an index
// into SHAPES (graph.ts). Colours arrive premultiplied (color.ts).
//
// A class's icon goes inside the shape, dark or light, whichever stands out more from the node's
// colour. It fades out on a node too small to read it on: shape and colour are enough without it.
//
// Two marks go on top, for the state of the view: a ring around the selected node and a dot in
// the middle of a pinned one, or at its corner while an icon shows in the middle. A transparent colour
// draws no mark.

import { NodeProgram, type ProgramInfo } from "sigma/rendering";
import type { NodeDisplayData, RenderParams } from "sigma/types";
import { floatColor } from "sigma/utils";

import type { EdgeAttributes, NodeAttributes } from "./graph.js";
import { ICONS_PER_ROW, iconTexture } from "./iconAtlas.js";

/** How far the triangle that carries a node reaches beyond the node's radius, so no shape or ring is clipped. */
const REACH = 1.85;

const VERTEX_SHADER_SOURCE = /* glsl */ `
attribute vec4 a_id;
attribute vec4 a_color;
attribute vec4 a_borderColor;
attribute vec4 a_ringColor;
attribute vec4 a_pinColor;
attribute vec2 a_position;
attribute float a_size;
attribute float a_shape;
// Its place in ICON_NAMES, counted from 1, and below zero if it is white. 0 is none.
attribute float a_icon;
attribute float a_angle;

uniform mat3 u_matrix;
uniform float u_sizeRatio;
uniform float u_correctionRatio;
uniform float u_cameraAngle;

varying vec4 v_color;
varying vec4 v_borderColor;
varying vec4 v_ringColor;
varying vec4 v_pinColor;
varying vec2 v_diffVector;
varying float v_radius;
varying float v_shape;
varying float v_icon;

const float bias = 255.0 / 254.0;

void main() {
  float size = a_size * u_correctionRatio / u_sizeRatio * 4.0;
  // The ring is at least a few pixels wide, so a small node needs room in pixels too.
  vec2 diffVector = (size * ${REACH.toFixed(2)} + 16.0 * u_correctionRatio) * vec2(cos(a_angle), sin(a_angle));
  // Two fingers can turn the view. A node turns about its place, and stays upright.
  float c = cos(u_cameraAngle);
  float s = sin(u_cameraAngle);
  vec2 position = a_position + mat2(c, s, -s, c) * diffVector;
  gl_Position = vec4((u_matrix * vec3(position, 1)).xy, 0, 1);

  v_diffVector = diffVector;
  v_radius = size / 2.0;
  v_shape = a_shape;
  v_icon = a_icon;
  v_borderColor = a_borderColor;
  v_ringColor = a_ringColor;
  v_pinColor = a_pinColor;

  #ifdef PICKING_MODE
  v_color = a_id;
  #else
  v_color = a_color;
  #endif

  v_color.a *= bias;
  v_borderColor.a *= bias;
  v_ringColor.a *= bias;
  v_pinColor.a *= bias;
}
`;

// Each branch is the distance from the shape's edge, negative inside. The sizes are chosen so
// the five shapes look about as large as each other at the same node size.
const FRAGMENT_SHADER_SOURCE = /* glsl */ `
precision highp float;

varying vec4 v_color;
varying vec4 v_borderColor;
varying vec4 v_ringColor;
varying vec4 v_pinColor;
varying vec2 v_diffVector;
varying float v_radius;
varying float v_shape;
varying float v_icon;

uniform float u_correctionRatio;
uniform sampler2D u_icons;

const vec4 transparent = vec4(0.0, 0.0, 0.0, 0.0);

float edgeDistance(vec2 p, float r) {
  vec2 a = abs(p);
  if (v_shape < 0.5) return length(p) - r;
  if (v_shape < 1.5) return max(a.x, a.y) - 0.86 * r;
  if (v_shape < 2.5) return (a.x + a.y - 1.25 * r) * 0.7071068;
  if (v_shape < 3.5) return max(a.x * 0.8660254 + a.y * 0.5, a.y) - 0.92 * r;
  float y = p.y + 0.27 * r;
  return max(a.x * 0.8660254 + y * 0.5, -y) - 0.62 * r;
}

// The node's colour with the icon on it. Both are premultiplied.
vec4 withIcon(vec4 color) {
  // A triangle's middle is lower, and has less room.
  bool triangle = v_shape > 3.5;
  float side = v_radius * (triangle ? 0.8 : 1.2);
  vec2 at = (v_diffVector + vec2(0.0, triangle ? 0.24 * v_radius : 0.0)) / side + 0.5;
  vec2 inside = step(vec2(0.0), at) * step(at, vec2(1.0));
  float icon = floor(abs(v_icon) - 0.5);
  vec2 cell = vec2(mod(icon, ${ICONS_PER_ROW}.0), floor(icon / ${ICONS_PER_ROW}.0));
  vec2 spot = clamp(vec2(at.x, 1.0 - at.y), 0.0, 1.0);
  float cover = texture2D(u_icons, (cell + spot) / ${ICONS_PER_ROW}.0).a * inside.x * inside.y;
  vec3 ink = v_icon < 0.0 ? vec3(1.0) : vec3(0.0);
  return mix(color, vec4(ink * v_color.a, v_color.a), cover);
}

void main(void) {
  float dist = edgeDistance(v_diffVector, v_radius);

  #ifdef PICKING_MODE
  // The drawn shape is dist <= 0. The triangle around it is larger, and a node of the
  // default size is a small target, so a click a little outside the shape still hits it.
  if (dist > v_radius * 0.6)
    gl_FragColor = transparent;
  else
    gl_FragColor = v_color;

  #else
  float feather = u_correctionRatio * 2.0;
  float ring = max(v_radius * 0.2, feather * 1.5);
  vec4 color = mix(v_color, v_borderColor, smoothstep(-ring - feather, -ring, dist));
  // How much of the icon shows: nothing without one, or on a node too small to read it on.
  float shows = step(0.5, abs(v_icon)) * smoothstep(6.0, 8.0, v_radius / feather);
  color = mix(color, withIcon(color), shows);
  float hole = length(v_diffVector) - v_radius * 0.36;
  color = mix(color, v_pinColor, v_pinColor.a * (1.0 - shows) * (1.0 - smoothstep(0.0, feather, hole)));
  float gap = max(v_radius * 0.18, feather * 1.5);
  float band = smoothstep(gap - feather, gap, dist) * (1.0 - smoothstep(gap * 2.0, gap * 2.0 + feather, dist));
  gl_FragColor = mix(color, transparent, clamp(dist / feather, 0.0, 1.0)) + v_ringColor * band;
  if (shows > 0.0) {
    // A triangle has no corner up there, so its mark sits on its side.
    vec2 corner = v_shape > 3.5 ? vec2(0.7, 0.35) : vec2(0.8);
    float badge = length(v_diffVector - corner * v_radius) - v_radius * 0.44;
    gl_FragColor = mix(gl_FragColor, vec4(v_borderColor.rgb, v_borderColor.a), shows * v_pinColor.a * (1.0 - smoothstep(0.0, feather, badge)));
    gl_FragColor = mix(gl_FragColor, v_pinColor, shows * v_pinColor.a * (1.0 - smoothstep(0.0, feather, badge + v_radius * 0.2)));
  }
  #endif
}
`;

const { UNSIGNED_BYTE, FLOAT } = WebGLRenderingContext;
const UNIFORMS = ["u_sizeRatio", "u_correctionRatio", "u_matrix", "u_cameraAngle", "u_icons"] as const;
type Uniform = (typeof UNIFORMS)[number];

type ShapeNodeData = NodeDisplayData & { borderColor?: string; ringColor?: string; pinColor?: string; shape?: number; icon?: number; lightIcon?: boolean };

const NONE = "rgba(0,0,0,0)";

export class NodeShapeProgram extends NodeProgram<Uniform, NodeAttributes, EdgeAttributes> {
  /** Sigma draws in more than one WebGL context, and a texture belongs to one. */
  private icons: { gl: WebGLRenderingContext; texture: WebGLTexture | null } | null = null;

  getDefinition() {
    return {
      VERTICES: 3,
      VERTEX_SHADER_SOURCE,
      FRAGMENT_SHADER_SOURCE,
      METHOD: WebGLRenderingContext.TRIANGLES,
      UNIFORMS,
      ATTRIBUTES: [
        { name: "a_position", size: 2, type: FLOAT },
        { name: "a_size", size: 1, type: FLOAT },
        { name: "a_color", size: 4, type: UNSIGNED_BYTE, normalized: true },
        { name: "a_borderColor", size: 4, type: UNSIGNED_BYTE, normalized: true },
        { name: "a_ringColor", size: 4, type: UNSIGNED_BYTE, normalized: true },
        { name: "a_pinColor", size: 4, type: UNSIGNED_BYTE, normalized: true },
        { name: "a_id", size: 4, type: UNSIGNED_BYTE, normalized: true },
        { name: "a_shape", size: 1, type: FLOAT },
        { name: "a_icon", size: 1, type: FLOAT },
      ],
      CONSTANT_ATTRIBUTES: [{ name: "a_angle", size: 1, type: FLOAT }],
      CONSTANT_DATA: [[0], [(2 * Math.PI) / 3], [(4 * Math.PI) / 3]],
    };
  }

  processVisibleItem(nodeIndex: number, startIndex: number, data: ShapeNodeData): void {
    const array = this.array;
    array[startIndex++] = data.x;
    array[startIndex++] = data.y;
    array[startIndex++] = data.size;
    array[startIndex++] = floatColor(data.color);
    array[startIndex++] = floatColor(data.borderColor ?? data.color);
    array[startIndex++] = floatColor(data.ringColor ?? NONE);
    array[startIndex++] = floatColor(data.pinColor ?? NONE);
    array[startIndex++] = nodeIndex;
    array[startIndex++] = data.shape ?? 0;
    array[startIndex++] = ((data.icon ?? -1) + 1) * (data.lightIcon ? -1 : 1);
  }

  setUniforms(params: RenderParams, { gl, uniformLocations }: ProgramInfo): void {
    const { u_sizeRatio, u_correctionRatio, u_matrix, u_cameraAngle, u_icons } = uniformLocations;
    // Not there when picking, which draws no icon.
    if (u_icons) {
      gl.activeTexture(gl.TEXTURE0);
      if (this.icons?.gl === gl) gl.bindTexture(gl.TEXTURE_2D, this.icons.texture);
      else this.icons = { gl, texture: iconTexture(gl) };
      gl.uniform1i(u_icons, 0);
    }
    gl.uniform1f(u_correctionRatio!, params.correctionRatio);
    gl.uniform1f(u_sizeRatio!, params.sizeRatio);
    gl.uniform1f(u_cameraAngle!, params.cameraAngle);
    gl.uniformMatrix3fv(u_matrix!, false, params.matrix);
  }

  kill(): void {
    this.icons?.gl.deleteTexture(this.icons.texture);
    this.icons = null;
    super.kill();
  }
}
