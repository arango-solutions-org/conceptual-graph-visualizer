// A sigma edge program that can draw a line solid, dashed or dotted. Sigma draws solid lines
// only, and the resolver uses a dashed line to say an edge is synthetic or uncertain.
//
// This is sigma's edge-clamped program (the body of its arrow: a line that stops short of the
// target node to leave room for the arrow head) with two additions. It stops at the
// source too, and leaves room only for a head that is there. And each vertex carries how
// far along the edge it is, measured in line thicknesses, and the fragment shader leaves gaps.
// Measuring in thicknesses keeps the dashes the same size on screen at every zoom.

import type { Arrow } from "@cgv/core";
import { EdgeProgram, createEdgeArrowHeadProgram, createEdgeCompoundProgram, type ProgramInfo } from "sigma/rendering";
import type { EdgeDisplayData, NodeDisplayData, RenderParams } from "sigma/types";
import { floatColor } from "sigma/utils";

import type { EdgeAttributes, NodeAttributes } from "./graph.js";
import { HEAD, reachOf } from "./shapes.js";

/** The line styles the resolver can name, in the order the program numbers them. */
export const LINE_STYLES = ["solid", "dashed", "dotted"] as const;

const VERTEX_SHADER_SOURCE = /* glsl */ `
attribute vec4 a_id;
attribute vec4 a_color;
attribute vec2 a_normal;
attribute float a_normalCoef;
attribute vec2 a_positionStart;
attribute vec2 a_positionEnd;
attribute float a_positionCoef;
attribute float a_radius;
attribute float a_radiusCoef;
attribute float a_sourceRadius;
attribute float a_sourceRadiusCoef;
attribute float a_lineStyle;
attribute float a_head;
attribute float a_sourceHead;

uniform mat3 u_matrix;
uniform float u_zoomRatio;
uniform float u_sizeRatio;
uniform float u_pixelRatio;
uniform float u_correctionRatio;
uniform float u_minEdgeThickness;
uniform float u_lengthToThicknessRatio;
uniform float u_feather;

varying vec4 v_color;
varying vec2 v_normal;
varying float v_thickness;
varying float v_feather;
varying float v_along;
varying float v_lineStyle;

const float bias = 255.0 / 254.0;

void main() {
  float minThickness = u_minEdgeThickness;

  // Of the node at this end.
  float radius = a_radius * a_radiusCoef + a_sourceRadius * a_sourceRadiusCoef;
  vec2 normal = a_normal * a_normalCoef;
  vec2 position = a_positionStart * (1.0 - a_positionCoef) + a_positionEnd * a_positionCoef;

  float normalLength = length(normal);
  vec2 unitNormal = normal / normalLength;

  float pixelsThickness = max(normalLength, minThickness * u_sizeRatio);
  float webGLThickness = pixelsThickness * u_correctionRatio / u_sizeRatio;

  // The line ends on the outline of the node, which may be one to see through, or on its head:
  float direction = sign(radius);
  float webGLNodeRadius = direction * radius * 2.0 * u_correctionRatio / u_sizeRatio;
  float head = a_head * abs(a_radiusCoef) + a_sourceHead * abs(a_sourceRadiusCoef);
  float webGLArrowHeadLength = head * webGLThickness * u_lengthToThicknessRatio * 2.0;

  vec2 compensationVector = vec2(-direction * unitNormal.y, direction * unitNormal.x) * (webGLNodeRadius + webGLArrowHeadLength);

  gl_Position = vec4((u_matrix * vec3(position + unitNormal * webGLThickness + compensationVector, 1)).xy, 0, 1);

  v_thickness = webGLThickness / u_zoomRatio;
  v_normal = unitNormal;
  v_feather = u_feather * u_correctionRatio / u_zoomRatio / u_pixelRatio * 2.0;

  // How far along the edge this vertex is, in line thicknesses.
  v_along = a_positionCoef * length(a_positionEnd - a_positionStart) / (2.0 * webGLThickness);
  v_lineStyle = a_lineStyle;

  #ifdef PICKING_MODE
  v_color = a_id;
  #else
  v_color = a_color;
  #endif

  v_color.a *= bias;
}
`;

const FRAGMENT_SHADER_SOURCE = /* glsl */ `
precision mediump float;

varying vec4 v_color;
varying vec2 v_normal;
varying float v_thickness;
varying float v_feather;
varying float v_along;
varying float v_lineStyle;

const vec4 transparent = vec4(0.0, 0.0, 0.0, 0.0);

void main(void) {
  // A dash is 5 thicknesses long with a gap of 3; a dot is 1 with a gap of 2. Both have round ends.
  float beyond = 0.0;
  if (v_lineStyle > 0.5) {
    float period = v_lineStyle < 1.5 ? 8.0 : 3.0;
    float drawn = v_lineStyle < 1.5 ? 5.0 : 1.0;
    float at = mod(v_along, period);
    beyond = 2.0 * max(max(0.5 - at, at - drawn + 0.5), 0.0);
    if (beyond > 1.0) discard;
  }

  #ifdef PICKING_MODE
  gl_FragColor = v_color;
  #else
  float dist = length(vec2(length(v_normal), beyond)) * v_thickness;
  float t = smoothstep(v_thickness - v_feather, v_thickness, dist);
  gl_FragColor = mix(v_color, transparent, t);
  #endif
}
`;

const { UNSIGNED_BYTE, FLOAT } = WebGLRenderingContext;
const UNIFORMS = [
  "u_matrix",
  "u_zoomRatio",
  "u_sizeRatio",
  "u_correctionRatio",
  "u_pixelRatio",
  "u_feather",
  "u_minEdgeThickness",
  "u_lengthToThicknessRatio",
] as const;
type Uniform = (typeof UNIFORMS)[number];

type StyledEdgeData = EdgeDisplayData & { lineStyle?: string; arrow?: Arrow };

const hasHead = ({ arrow = "target" }: StyledEdgeData, end: "source" | "target"): boolean => arrow === end || arrow === "both";

/** How far the node at one end reaches toward the other, so that a head ends on its outline. */
function reachToward(node: NodeDisplayData & { shape?: number }, other: NodeDisplayData): number {
  return (node.size || 1) * reachOf(node.shape ?? 0, other.x - node.x, other.y - node.y);
}

class EdgeStyledLineProgram extends EdgeProgram<Uniform, NodeAttributes, EdgeAttributes> {
  getDefinition() {
    return {
      VERTICES: 6,
      VERTEX_SHADER_SOURCE,
      FRAGMENT_SHADER_SOURCE,
      METHOD: WebGLRenderingContext.TRIANGLES,
      UNIFORMS,
      ATTRIBUTES: [
        { name: "a_positionStart", size: 2, type: FLOAT },
        { name: "a_positionEnd", size: 2, type: FLOAT },
        { name: "a_normal", size: 2, type: FLOAT },
        { name: "a_color", size: 4, type: UNSIGNED_BYTE, normalized: true },
        { name: "a_id", size: 4, type: UNSIGNED_BYTE, normalized: true },
        { name: "a_radius", size: 1, type: FLOAT },
        { name: "a_lineStyle", size: 1, type: FLOAT },
        { name: "a_sourceRadius", size: 1, type: FLOAT },
        { name: "a_head", size: 1, type: FLOAT },
        { name: "a_sourceHead", size: 1, type: FLOAT },
      ],
      CONSTANT_ATTRIBUTES: [
        // a_positionCoef is 0 at the source and 1 at the target.
        { name: "a_positionCoef", size: 1, type: FLOAT },
        { name: "a_normalCoef", size: 1, type: FLOAT },
        { name: "a_radiusCoef", size: 1, type: FLOAT },
        { name: "a_sourceRadiusCoef", size: 1, type: FLOAT },
      ],
      CONSTANT_DATA: [
        [0, 1, 0, -1],
        [0, -1, 0, 1],
        [1, 1, 1, 0],
        [1, 1, 1, 0],
        [0, -1, 0, 1],
        [1, -1, -1, 0],
      ],
    };
  }

  processVisibleItem(edgeIndex: number, startIndex: number, sourceData: NodeDisplayData, targetData: NodeDisplayData, data: StyledEdgeData): void {
    const thickness = data.size || 1;
    const x1 = sourceData.x;
    const y1 = sourceData.y;
    const x2 = targetData.x;
    const y2 = targetData.y;
    const dx = x2 - x1;
    const dy = y2 - y1;
    let length = dx * dx + dy * dy;
    let n1 = 0;
    let n2 = 0;
    if (length) {
      length = 1 / Math.sqrt(length);
      n1 = -dy * length * thickness;
      n2 = dx * length * thickness;
    }
    const lineStyle = LINE_STYLES.indexOf(data.lineStyle as (typeof LINE_STYLES)[number]);
    const array = this.array;
    array[startIndex++] = x1;
    array[startIndex++] = y1;
    array[startIndex++] = x2;
    array[startIndex++] = y2;
    array[startIndex++] = n1;
    array[startIndex++] = n2;
    array[startIndex++] = floatColor(data.color);
    array[startIndex++] = edgeIndex;
    array[startIndex++] = reachToward(targetData, sourceData);
    array[startIndex++] = lineStyle < 0 ? 0 : lineStyle;
    array[startIndex++] = reachToward(sourceData, targetData);
    array[startIndex++] = hasHead(data, "target") ? 1 : 0;
    array[startIndex++] = hasHead(data, "source") ? 1 : 0;
  }

  setUniforms(params: RenderParams, { gl, uniformLocations }: ProgramInfo): void {
    gl.uniformMatrix3fv(uniformLocations.u_matrix!, false, params.matrix);
    gl.uniform1f(uniformLocations.u_zoomRatio!, params.zoomRatio);
    gl.uniform1f(uniformLocations.u_sizeRatio!, params.sizeRatio);
    gl.uniform1f(uniformLocations.u_correctionRatio!, params.correctionRatio);
    gl.uniform1f(uniformLocations.u_pixelRatio!, params.pixelRatio);
    gl.uniform1f(uniformLocations.u_feather!, params.antiAliasingFeather);
    gl.uniform1f(uniformLocations.u_minEdgeThickness!, params.minEdgeThickness);
    gl.uniform1f(uniformLocations.u_lengthToThicknessRatio!, HEAD.lengthToThicknessRatio);
  }
}

/** The heads at one end, of the edges that have one there. */
function headsAt(end: "source" | "target") {
  return class extends createEdgeArrowHeadProgram<NodeAttributes, EdgeAttributes>({ ...HEAD, extremity: end }) {
    override process(edgeIndex: number, offset: number, source: NodeDisplayData, target: NodeDisplayData, data: StyledEdgeData): void {
      if (!hasHead(data, end)) return super.process(edgeIndex, offset, source, target, { ...data, hidden: true });
      const [from, to] = end === "source" ? [{ ...source, size: reachToward(source, target) }, target] : [source, { ...target, size: reachToward(target, source) }];
      super.process(edgeIndex, offset, from, to, data);
    }
  };
}

/** A line that is solid, dashed or dotted, as the edge's `lineStyle` says, with heads as its `arrow` says. */
export const EdgeStyledArrowProgram = createEdgeCompoundProgram<NodeAttributes, EdgeAttributes>([
  EdgeStyledLineProgram,
  headsAt("target"),
  headsAt("source"),
]);
