// What opens under a row of the legend: the settings of one class or relationship, each with the
// class it comes from if that is another one. A change is handed over when it is made, and not at
// every step of a slider, so that it is one step of undo.

import type { ClassSettings, ClassStyleSpec, LineStyle, NodeShape, RelationshipSettings, RelationshipStyleSpec, StyleSetting, ThemeMode } from "@cgv/core";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { CHROME } from "./chrome.js";
import { ICON_NAMES } from "./icons.js";
import { LineSwatch, ShapeSwatch } from "./swatches.js";

const SHAPES: ReadonlyArray<readonly [NodeShape, string]> = [["circle", "Circle"], ["square", "Square"], ["diamond", "Diamond"], ["hexagon", "Hexagon"], ["triangle", "Triangle"]];
const LINES: ReadonlyArray<readonly [LineStyle, string]> = [["solid", "Solid"], ["dashed", "Dashed"], ["dotted", "Dotted"]];

/** `none` in a display spec, for a class that is to have no icon although its name calls for one. */
const NO_ICON = "none";

/** An input that says what it holds when the choice is made, and not at each step on the way. */
function Settled({ value, onSettle, show, ...rest }: {
  type: "color" | "range";
  value: string;
  onSettle: (value: string) => void;
  /** What stands beside it. */
  show?: (value: string) => string;
  min?: number;
  max?: number;
  step?: number;
  id: string;
  style?: CSSProperties;
}) {
  /** What it was moved to from `value`, until the choice is made. After that it shows what became of it. */
  const [moved, setMoved] = useState<{ from: string; to: string } | null>(null);
  const held = moved?.from === value ? moved.to : value;
  const input = useRef<HTMLInputElement>(null);
  const settle = useRef(onSettle);
  settle.current = onSettle;
  useEffect(() => {
    const at = input.current!;
    // React's `onChange` is the browser's `input`. This is the browser's own `change`.
    const done = () => {
      settle.current(at.value);
      setMoved(null);
    };
    at.addEventListener("change", done);
    return () => at.removeEventListener("change", done);
  }, []);
  return (
    <>
      <input ref={input} value={held} onChange={(event) => setMoved({ from: value, to: event.target.value })} {...rest} />
      {show && <span style={{ flex: "none", minWidth: 24, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{show(held)}</span>}
    </>
  );
}

interface FrameProps {
  theme: ThemeMode;
  /** The name of the class that a setting comes from, if it is another one than this. */
  from: (setting: StyleSetting<unknown>) => string | null;
}

function Line({ label, setting, from, theme, htmlFor, children }: FrameProps & { label: string; setting: StyleSetting<unknown>; htmlFor?: string; children: ReactNode }) {
  const source = from(setting);
  const Name = htmlFor ? "label" : "span";
  return (
    <div style={{ display: "grid", gridTemplateColumns: "56px minmax(0, 1fr)", columnGap: 8, alignItems: "center" }}>
      <Name {...(htmlFor ? { htmlFor } : {})}>{label}</Name>
      <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 32 }}>{children}</div>
      {source && <span style={{ gridColumn: 2, color: CHROME[theme].quiet, fontSize: 13, lineHeight: "18px" }}>From {source}</span>}
    </div>
  );
}

const button = (theme: ThemeMode): CSSProperties => ({
  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, minWidth: 32, height: 32, padding: "0 6px",
  border: `1px solid ${CHROME[theme].line}`, borderRadius: 8, background: "transparent", color: "inherit", font: "inherit", cursor: "pointer",
});

/** One of a few, drawn as buttons. */
function Choice<T extends string>({ label, value, options, draw, onChoose, theme }: {
  label: string;
  /** Null for none of them. */
  value: T | null;
  options: ReadonlyArray<readonly [T, string]>;
  draw: (value: T) => ReactNode;
  onChoose: (value: T) => void;
  theme: ThemeMode;
}) {
  return (
    <div role="group" aria-label={label} style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
      {options.map(([each, name]) => (
        <button key={each} type="button" title={name} aria-label={name} aria-pressed={each === value} onClick={() => { if (each !== value) onChoose(each); }}
          style={{ ...button(theme), ...(each === value ? { border: `1px solid ${CHROME[theme].selected}`, boxShadow: `inset 0 0 0 1px ${CHROME[theme].selected}` } : {}) }}>
          {draw(each)}
        </button>
      ))}
    </div>
  );
}

function Names({ id, value, options, automatic, onChoose, theme }: {
  id: string;
  value: string | null;
  /** Properties, with their labels. */
  options: ReadonlyArray<readonly [string, string]>;
  automatic: string;
  onChoose: (value: string) => void;
  theme: ThemeMode;
}) {
  const all = value === null || options.some(([each]) => each === value) ? options : [...options, [value, value] as const];
  return (
    <select id={id} value={value ?? ""} onChange={(event) => onChoose(event.target.value)}
      style={{ width: "100%", height: 32, padding: "0 6px", border: `1px solid ${CHROME[theme].line}`, borderRadius: 8, background: CHROME[theme].hoverBox, color: "inherit", font: "inherit" }}>
      <option value="">{automatic}</option>
      {all.map(([each, name]) => <option key={each} value={each}>{name}</option>)}
    </select>
  );
}

const colorInput: CSSProperties = { width: 48, height: 32, padding: 2, border: 0, background: "transparent", cursor: "pointer" };
const slider = (theme: ThemeMode): CSSProperties => ({ flex: 1, minWidth: 0, accentColor: CHROME[theme].selected });
/** What a color input can hold. Any other way to write a color is drawn, and starts from black here. */
const asHex = (color: string): string => (/^#[0-9a-f]{6}$/i.test(color) ? color : "#000000");

const frame: CSSProperties = { display: "grid", gap: 8, padding: "4px 0 12px 32px" };

export interface ClassEditorProps extends FrameProps {
  settings: ClassSettings;
  /** Properties that can be the label, with their own labels. */
  names: ReadonlyArray<readonly [string, string]>;
  onChange: (style: ClassStyleSpec) => void;
  children?: ReactNode;
}

export function ClassEditor({ settings, names, onChange, theme, from, children }: ClassEditorProps) {
  const id = useId();
  const [choosing, setChoosing] = useState(false);
  const { color, borderColor, icon, shape, size, labelAttribute } = settings;
  const drawn = (as: { shape?: NodeShape; icon?: string | null }) => (
    <ShapeSwatch shape={as.shape ?? shape.value} color={color.value} borderColor={borderColor.value} opacity={1} icon={as.icon} />
  );
  const about = { theme, from };
  return (
    <div style={frame}>
      <Line label="Color" setting={color} htmlFor={`${id}color`} {...about}>
        <Settled id={`${id}color`} type="color" value={asHex(color.value)} style={colorInput}
          // An empty border is a shade of the color. One that the theme sets was made for another color.
          onSettle={(value) => onChange({ color: value, borderColor: "" })} />
      </Line>
      <Line label="Icon" setting={icon} {...about}>
        <button type="button" aria-label={`Icon: ${icon.value ?? NO_ICON}`} aria-expanded={choosing} onClick={() => setChoosing(!choosing)} style={button(theme)}>
          {drawn({ icon: icon.value })}{icon.value ?? "None"}
        </button>
      </Line>
      {choosing && (
        <div style={{ maxHeight: 176, overflowY: "auto", padding: 2 }}>
          <Choice label="Icon" value={icon.value ?? NO_ICON} options={[NO_ICON, ...ICON_NAMES].map((name) => [name, name === NO_ICON ? "None" : name] as const)}
            draw={(name) => drawn({ icon: name === NO_ICON ? null : name })} onChoose={(value) => onChange({ icon: value })} theme={theme} />
        </div>
      )}
      <Line label="Shape" setting={shape} {...about}>
        <Choice label="Shape" value={shape.value} options={SHAPES} draw={(value) => drawn({ shape: value })} onChoose={(value) => onChange({ shape: value })} theme={theme} />
      </Line>
      <Line label="Size" setting={size} htmlFor={`${id}size`} {...about}>
        <Settled id={`${id}size`} type="range" min={4} max={Math.max(40, size.value)} step={1} value={String(size.value)} show={(value) => value} onSettle={(value) => onChange({ size: Number(value) })} style={slider(theme)} />
      </Line>
      <Line label="Label" setting={labelAttribute} htmlFor={`${id}label`} {...about}>
        <Names id={`${id}label`} value={labelAttribute.value} options={names} automatic="Name of the node" onChoose={(value) => onChange({ labelAttribute: value })} theme={theme} />
      </Line>
      {children}
    </div>
  );
}

export interface RelationshipEditorProps extends FrameProps {
  settings: RelationshipSettings;
  names: ReadonlyArray<readonly [string, string]>;
  onChange: (style: RelationshipStyleSpec) => void;
  children?: ReactNode;
}

export function RelationshipEditor({ settings, names, onChange, theme, from, children }: RelationshipEditorProps) {
  const id = useId();
  const { color, width, lineStyle, labelAttribute } = settings;
  const about = { theme, from };
  return (
    <div style={frame}>
      <Line label="Color" setting={color} htmlFor={`${id}color`} {...about}>
        <Settled id={`${id}color`} type="color" value={asHex(color.value)} onSettle={(value) => onChange({ color: value })} style={colorInput} />
      </Line>
      <Line label="Width" setting={width} htmlFor={`${id}width`} {...about}>
        <Settled id={`${id}width`} type="range" min={0.5} max={Math.max(10, width.value)} step={0.5} value={String(width.value)} show={(value) => value} onSettle={(value) => onChange({ width: Number(value) })} style={slider(theme)} />
      </Line>
      <Line label="Line" setting={lineStyle} {...about}>
        {/* Until it is set, edges can differ: a synthetic one is dashed. */}
        <Choice label="Line" value={lineStyle.from === undefined ? null : lineStyle.value} options={LINES} draw={(value) => <LineSwatch color={color.value} width={2} lineStyle={value} opacity={1} />} onChoose={(value) => onChange({ lineStyle: value })} theme={theme} />
      </Line>
      <Line label="Label" setting={labelAttribute} htmlFor={`${id}label`} {...about}>
        <Names id={`${id}label`} value={labelAttribute.value} options={names} automatic="Name of the relationship" onChoose={(value) => onChange({ labelAttribute: value })} theme={theme} />
      </Line>
      {children}
    </div>
  );
}

export function EditorButtons({ theme, children }: { theme: ThemeMode; children: ReadonlyArray<{ label: string; run: () => void } | null> }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      {children.flatMap((each) => (each ? <button key={each.label} type="button" onClick={each.run} style={{ ...button(theme), padding: "0 10px" }}>{each.label}</button> : []))}
    </div>
  );
}
