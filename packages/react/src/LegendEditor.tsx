// What opens under a row of the legend: the settings of one class or relationship, each with the
// class it comes from if that is another one. A change is handed over when it is made, and not at
// every step of a slider, so that it is one step of undo.

import type { Arrow, ClassSettings, ClassStyleSpec, LineStyle, NodeShape, RelationshipSettings, RelationshipStyleSpec, StyleSetting, ThemeMode } from "@cgv/core";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { CHROME } from "./chrome.js";
import { ICON_NAMES } from "./icons.js";
import { LineSwatch, ShapeSwatch } from "./swatches.js";

export const SHAPES: ReadonlyArray<readonly [NodeShape, string]> = [["circle", "Circle"], ["square", "Square"], ["diamond", "Diamond"], ["hexagon", "Hexagon"], ["triangle", "Triangle"]];
export const LINES: ReadonlyArray<readonly [LineStyle, string]> = [["solid", "Solid"], ["dashed", "Dashed"], ["dotted", "Dotted"]];

const ARROWS: ReadonlyArray<readonly [Arrow, string]> = [["target", "To the target"], ["source", "To the source"], ["both", "Both ways"], ["none", "No arrow"]];

/** `none` in a display spec, for a class that is to have no icon although its name calls for one. */
export const NO_ICON = "none";

/** An input that says what it holds when the choice is made, and not at each step on the way. */
export function Settled({ value, onSettle, show, ...rest }: {
  type: "color" | "range" | "text" | "number";
  value: string;
  onSettle: (value: string) => void;
  /** What stands beside it. */
  show?: (value: string) => string;
  min?: number;
  max?: number;
  step?: number | "any";
  id: string;
  style?: CSSProperties;
  list?: string;
  placeholder?: string;
  autoFocus?: boolean;
  "aria-label"?: string;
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
}

interface FromProps extends FrameProps {
  /** The name of the class that a setting comes from, if it is another one than this. */
  from: (setting: StyleSetting<unknown>) => string | null;
}

export function Line({ label, source, theme, htmlFor, children }: FrameProps & {
  label: string;
  /** What the setting is from, if that is something else. */
  source?: string | null;
  htmlFor?: string;
  children: ReactNode;
}) {
  const Name = htmlFor ? "label" : "span";
  return (
    <div style={{ display: "grid", gridTemplateColumns: "56px minmax(0, 1fr)", columnGap: 8, alignItems: "center" }}>
      <Name {...(htmlFor ? { htmlFor } : {})}>{label}</Name>
      <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 32 }}>{children}</div>
      {source && <span style={{ gridColumn: 2, color: CHROME[theme].quiet, fontSize: 13, lineHeight: "18px" }}>From {source}</span>}
    </div>
  );
}

export const button = (theme: ThemeMode): CSSProperties => ({
  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, minWidth: 32, height: 32, padding: "0 6px",
  border: `1px solid ${CHROME[theme].line}`, borderRadius: 8, background: "transparent", color: "inherit", font: "inherit", cursor: "pointer",
});

/** A select or a text to fill in. */
export const field = (theme: ThemeMode): CSSProperties => ({
  width: "100%", minWidth: 0, height: 32, boxSizing: "border-box", padding: "0 6px",
  border: `1px solid ${CHROME[theme].line}`, borderRadius: 8, background: CHROME[theme].hoverBox, color: "inherit", font: "inherit",
});

/** One of a few, drawn as buttons. */
export function Choice<T extends string>({ label, value, options, draw, onChoose, theme }: {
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
      style={field(theme)}>
      <option value="">{automatic}</option>
      {all.map(([each, name]) => <option key={each} value={each}>{name}</option>)}
    </select>
  );
}

export const colorInput: CSSProperties = { width: 48, height: 32, padding: 2, border: 0, background: "transparent", cursor: "pointer" };
export const slider = (theme: ThemeMode): CSSProperties => ({ flex: 1, minWidth: 0, accentColor: CHROME[theme].selected });
/** What a color input can hold. Any other way to write a color is drawn, and starts from black here. */
export const asHex = (color: string): string => (/^#[0-9a-f]{6}$/i.test(color) ? color : "#000000");

export const frame: CSSProperties = { display: "grid", gap: 8, padding: "4px 0 12px 32px" };

/** The icon, and under it all that there are once it is asked for. */
export function IconLine({ value, source, draw, onChoose, theme, children }: FrameProps & {
  /** Null for none. */
  value: string | null;
  source?: string | null;
  draw: (icon: string | null) => ReactNode;
  onChoose: (value: string) => void;
  children?: ReactNode;
}) {
  const [choosing, setChoosing] = useState(false);
  return (
    <>
      <Line label="Icon" source={source ?? null} theme={theme}>
        <button type="button" aria-label={`Icon: ${value ?? NO_ICON}`} aria-expanded={choosing} onClick={() => setChoosing(!choosing)} style={button(theme)}>
          {draw(value)}{value ?? "None"}
        </button>
        {children}
      </Line>
      {choosing && (
        <div style={{ maxHeight: 176, overflowY: "auto", padding: 2 }}>
          <Choice label="Icon" value={value ?? NO_ICON} options={[NO_ICON, ...ICON_NAMES].map((name) => [name, name === NO_ICON ? "None" : name] as const)}
            draw={(name) => draw(name === NO_ICON ? null : name)} onChoose={onChoose} theme={theme} />
        </div>
      )}
    </>
  );
}

/** The properties shown under the name of a node that the pointer is on, and the choice of them once it is asked for. */
function HoverLine({ value, source, options, onChange, theme }: FrameProps & {
  value: readonly string[];
  source: string | null;
  /** Properties, with their labels. */
  options: ReadonlyArray<readonly [string, string]>;
  onChange: (value: string[]) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const all = [...options, ...value.filter((each) => !options.some(([iri]) => iri === each)).map((each) => [each, each] as const)];
  const chosen = all.filter(([each]) => value.includes(each));
  return (
    <>
      <Line label="Hover" source={source} theme={theme}>
        <button type="button" aria-label={`On hover: ${chosen.map(([, name]) => name).join(", ") || "name only"}`} aria-expanded={choosing} disabled={all.length === 0} onClick={() => setChoosing(!choosing)}
          style={{ ...button(theme), justifyContent: "start", flex: 1, minWidth: 0 }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{chosen.map(([, name]) => name).join(", ") || "Name only"}</span>
        </button>
      </Line>
      {choosing && (
        <div role="group" aria-label="On hover" style={{ maxHeight: 176, overflowY: "auto", padding: "2px 2px 2px 64px" }}>
          {all.map(([each, name]) => (
            <label key={each} style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 28, overflowWrap: "anywhere" }}>
              <input type="checkbox" checked={value.includes(each)} style={{ accentColor: CHROME[theme].selected }}
                onChange={(event) => onChange(all.map(([iri]) => iri).filter((iri) => (iri === each ? event.target.checked : value.includes(iri))))} />
              {name}
            </label>
          ))}
        </div>
      )}
    </>
  );
}

export interface ClassEditorProps extends FromProps {
  settings: ClassSettings;
  /** Properties that can be the label, with their own labels. */
  names: ReadonlyArray<readonly [string, string]>;
  onChange: (style: ClassStyleSpec) => void;
  children?: ReactNode;
}

export function ClassEditor({ settings, names, onChange, theme, from, children }: ClassEditorProps) {
  const id = useId();
  const { color, borderColor, icon, shape, size, labelAttribute, hoverInfoAttributes } = settings;
  const drawn = (as: { shape?: NodeShape; icon?: string | null }) => (
    <ShapeSwatch shape={as.shape ?? shape.value} color={color.value} borderColor={borderColor.value} opacity={1} icon={as.icon} />
  );
  return (
    <div style={frame}>
      <Line label="Color" source={from(color)} htmlFor={`${id}color`} theme={theme}>
        <Settled id={`${id}color`} type="color" value={asHex(color.value)} style={colorInput}
          // An empty border is a shade of the color. One that the theme sets was made for another color.
          onSettle={(value) => onChange({ color: value, borderColor: "" })} />
      </Line>
      <IconLine value={icon.value} source={from(icon)} draw={(name) => drawn({ icon: name })} onChoose={(value) => onChange({ icon: value })} theme={theme} />
      <Line label="Shape" source={from(shape)} theme={theme}>
        <Choice label="Shape" value={shape.value} options={SHAPES} draw={(value) => drawn({ shape: value })} onChoose={(value) => onChange({ shape: value })} theme={theme} />
      </Line>
      <Line label="Size" source={from(size)} htmlFor={`${id}size`} theme={theme}>
        <Settled id={`${id}size`} type="range" min={4} max={Math.max(40, size.value)} step={1} value={String(size.value)} show={(value) => value} onSettle={(value) => onChange({ size: Number(value) })} style={slider(theme)} />
      </Line>
      <Line label="Label" source={from(labelAttribute)} htmlFor={`${id}label`} theme={theme}>
        <Names id={`${id}label`} value={labelAttribute.value} options={names} automatic="Name of the node" onChoose={(value) => onChange({ labelAttribute: value })} theme={theme} />
      </Line>
      <HoverLine value={hoverInfoAttributes.value} source={from(hoverInfoAttributes)} options={names} onChange={(value) => onChange({ hoverInfoAttributes: value })} theme={theme} />
      {children}
    </div>
  );
}

export interface RelationshipEditorProps extends FromProps {
  settings: RelationshipSettings;
  names: ReadonlyArray<readonly [string, string]>;
  onChange: (style: RelationshipStyleSpec) => void;
  children?: ReactNode;
}

export function RelationshipEditor({ settings, names, onChange, theme, from, children }: RelationshipEditorProps) {
  const id = useId();
  const { color, width, lineStyle, arrow, labelAttribute } = settings;
  return (
    <div style={frame}>
      <Line label="Color" source={from(color)} htmlFor={`${id}color`} theme={theme}>
        <Settled id={`${id}color`} type="color" value={asHex(color.value)} onSettle={(value) => onChange({ color: value })} style={colorInput} />
      </Line>
      <Line label="Width" source={from(width)} htmlFor={`${id}width`} theme={theme}>
        <Settled id={`${id}width`} type="range" min={0.5} max={Math.max(10, width.value)} step={0.5} value={String(width.value)} show={(value) => value} onSettle={(value) => onChange({ width: Number(value) })} style={slider(theme)} />
      </Line>
      <Line label="Line" source={from(lineStyle)} theme={theme}>
        {/* Until it is set, edges can differ: a synthetic one is dashed. */}
        <Choice label="Line" value={lineStyle.from === undefined ? null : lineStyle.value} options={LINES} draw={(value) => <LineSwatch color={color.value} width={2} lineStyle={value} opacity={1} />} onChoose={(value) => onChange({ lineStyle: value })} theme={theme} />
      </Line>
      <Line label="Arrow" source={from(arrow)} theme={theme}>
        <Choice label="Arrow" value={arrow.value} options={ARROWS} draw={(value) => <LineSwatch color={color.value} width={1.5} lineStyle="solid" opacity={1} arrow={value} />} onChoose={(value) => onChange({ arrow: value })} theme={theme} />
      </Line>
      <Line label="Label" source={from(labelAttribute)} htmlFor={`${id}label`} theme={theme}>
        <Names id={`${id}label`} value={labelAttribute.value} options={names} automatic="Name of the relationship" onChoose={(value) => onChange({ labelAttribute: value })} theme={theme} />
      </Line>
      {children}
    </div>
  );
}

export function EditorButtons({ theme, children }: { theme: ThemeMode; children: ReadonlyArray<{ label: string; run: () => void; disabled?: boolean } | null> }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      {children.flatMap((each) => (each ? <button key={each.label} type="button" disabled={each.disabled} onClick={each.run} style={{ ...button(theme), padding: "0 10px", ...(each.disabled ? { opacity: 0.5, cursor: "default" } : {}) }}>{each.label}</button> : []))}
    </div>
  );
}
