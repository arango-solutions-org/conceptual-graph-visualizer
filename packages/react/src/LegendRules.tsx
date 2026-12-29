// The legend's rules, once they can be changed: all of them in the order they run, each with what
// it did, and an editor for the one that is open. What a rule can test is said by the Rust core.

import {
  editRules, hasRules, ruleTerms,
  type ComparisonOp, type MissingPolicy, type OntologyModel, type RuleSettings, type RuleTerm, type StaticRuleApply, type StaticRuleCondition, type StaticRuleSpec, type ThemeMode,
} from "@cgv/core";
import { useId, useMemo, useState, type ReactNode } from "react";

import { CHROME } from "./chrome.js";
import type { ResolvedGraph } from "./graph.js";
import type { LegendEditing } from "./GraphLegend.js";
import type { LegendRelationshipRow } from "./legend.js";
import { asHex, button, Choice, colorInput, EditorButtons, field, frame, IconLine, Line, LINES, NO_ICON, Settled, SHAPES, slider } from "./LegendEditor.js";
import { Row, Section } from "./LegendRow.js";
import { LineSwatch, ShapeSwatch } from "./swatches.js";

const OPS: Record<ComparisonOp, string> = {
  "=": "is", "!=": "is not", ">": "is more than", ">=": "is at least", "<": "is less than", "<=": "is at most",
  in: "is one of", notNull: "has a value", isNull: "has no value",
};
const comparesOrder = (op: ComparisonOp): boolean => op === ">" || op === ">=" || op === "<" || op === "<=";
const needsValue = (op: ComparisonOp): boolean => op !== "isNull" && op !== "notNull";

const MISSING: ReadonlyArray<readonly [MissingPolicy["policy"], string]> = [["notEvaluated", "Not evaluated"], ["hide", "Hidden"], ["show", "Drawn as usual"]];

/** What a rule can change, with what it starts from. */
const STYLES = {
  node: [["color", "Color", "semantic.warn"], ["icon", "Icon", "star"], ["shape", "Shape", "diamond"], ["size", "Size", 20], ["opacity", "Opacity", 0.5]],
  edge: [["color", "Color", "semantic.warn"], ["width", "Width", 4], ["lineStyle", "Line", "dashed"], ["opacity", "Opacity", 0.5]],
} as const satisfies Record<StaticRuleSpec["scope"], ReadonlyArray<readonly [keyof StaticRuleApply, string, string | number]>>;
type Style = (typeof STYLES)["node" | "edge"][number][0];

const has = (apply: StaticRuleApply, style: Style): boolean =>
  (style === "color" ? Boolean(apply.color || apply.borderColor || (apply.mode === "modulate" && apply.modulate)) : apply[style] !== undefined);

/** With one style changed, or without it for undefined. A color also takes the place of the ways to say one. */
function styled({ scope, apply }: StaticRuleSpec, style: Style, value: string | number | undefined): StaticRuleApply {
  const { [style]: _, ...others } = apply;
  if (style !== "color") return value === undefined ? others : { ...others, [style]: value };
  const { borderColor: _border, mode: _mode, modulate: _mix, ...plain } = others as StaticRuleApply;
  return value === undefined ? plain : { ...plain, color: value as string, ...(scope === "node" ? { borderColor: value as string } : {}) };
}

/** A condition on another property or with another comparison, with as much of the value as still fits. */
function conditionOn(term: RuleTerm, was: StaticRuleCondition | null, wanted: ComparisonOp): StaticRuleCondition {
  const op = term.ops.includes(wanted) ? wanted : "=";
  if (!needsValue(op)) return { property: term.property, op };
  const list = was?.value === undefined || was.value === null ? [] : Array.isArray(was.value) ? was.value : [was.value];
  const fitting = comparesOrder(op) ? list.filter((value) => typeof value === "number") : list;
  const missing = was?.missing ?? (term.nullable ? { policy: "notEvaluated" as const } : undefined);
  return { property: term.property, op, ...(fitting.length > 0 ? { value: op === "in" ? fitting : fitting[0] } : {}), ...(missing ? { missing } : {}) };
}

/** What was typed as a value of the property. Undefined if it is none. */
function valueOf(text: string, term: RuleTerm, op: ComparisonOp, seen: readonly unknown[]): unknown {
  const one = (part: string): unknown => {
    const typed = part.trim();
    if (typed === "") return undefined;
    if (term.kind === "number" || comparesOrder(op)) return Number.isFinite(Number(typed)) ? Number(typed) : undefined;
    if (term.kind === "boolean") return typed === "true";
    // An ontology that does not say what the values are leaves it to those on screen.
    return seen.find((value) => String(value) === typed) ?? typed;
  };
  if (op !== "in") return one(text);
  const all = text.split(",").map(one).filter((value) => value !== undefined);
  return all.length > 0 ? all : undefined;
}

const textOf = (value: unknown): string => (value === undefined || value === null ? "" : Array.isArray(value) ? value.map(String).join(", ") : String(value));

/** As many values are offered to compare with. */
const MAX_OFFERED = 100;

type Named = ReadonlyArray<readonly [string, string]>;
const byName = (all: Named): Named => [...all].sort(([, a], [, b]) => a.localeCompare(b));

/** What a rule is for, as the value of an option: its scope, and the class or relationship if there is one. */
const placeOf = ({ scope, class: of }: Pick<StaticRuleSpec, "scope" | "class">): string => (of ? `${scope} ${of}` : scope);

export interface RuleSectionProps {
  graph: ResolvedGraph;
  ontology: OntologyModel;
  editing: LegendEditing;
  rules: readonly RuleSettings[];
  /** The relationships on screen. */
  drawn: readonly LegendRelationshipRow[];
  theme: ThemeMode;
  /** The id of the rule whose editor is open. */
  opened: string | null;
  onOpen: (id: string | null) => void;
}

export function RuleSection({ graph, ontology, editing, rules, drawn, theme, opened, onOpen }: RuleSectionProps) {
  const { edits, onEdit, edgeOf, nodeOf, fixedRules = [] } = editing;
  /** The rule that was made last, whose name is to be given. */
  const [made, setMade] = useState<string | null>(null);
  const was = useMemo(() => rules.map(({ rule }) => rule), [rules]);
  const all = useMemo(() => ruleTerms(ontology), [ontology]);
  const counts = useMemo(() => new Map(graph.columns.legend.rules.map((rule) => [rule.id, rule.count])), [graph]);
  const edges = useMemo(() => graph.view.edges.map((edge) => edgeOf?.(edge.id) ?? edge), [graph, edgeOf]);
  const nodes = useMemo(() => graph.view.nodes.map((node) => nodeOf?.(node.id) ?? node), [graph, nodeOf]);
  const places = useMemo(() => {
    // One that the core draws, such as that of a subclass, is not in the ontology.
    const relationships = new Map([...drawn.flatMap(({ property, label }) => (property === null ? [] : [[property, label] as const])), ...ontology.properties.flatMap(({ iri, label, kind }) => (kind === "datatype" ? [] : [[iri, label || iri] as const]))]);
    return { classes: byName(ontology.classes.map(({ iri, label }) => [iri, label || iri] as const)), relationships: byName([...relationships]) };
  }, [drawn, ontology]);

  const write = (next: readonly StaticRuleSpec[] | null) => onEdit((layer) => editRules(layer, was, next));
  const put = (rule: StaticRuleSpec) => write(was.map((each) => (each.id === rule.id ? rule : each)));
  const move = (from: number, to: number) => {
    const next = [...was];
    next.splice(to, 0, ...next.splice(from, 1));
    write(next);
  };
  /** What rules for a place can test. First what is there on screen: for edges, the ontology does not say what they have. */
  const termsFor = ({ scope, class: of }: Pick<StaticRuleSpec, "scope" | "class">): RuleTerm[] => {
    const drawn = scope === "node" ? nodes : edges.filter((edge) => !of || edge.property === of);
    const carried = new Set(drawn.flatMap(({ attributes }) => Object.keys(attributes ?? {})));
    const [here, others] = [[] as RuleTerm[], [] as RuleTerm[]];
    for (const term of scope === "node" && of ? ruleTerms(ontology, of) : all) (carried.has(term.property) ? here : others).push(term);
    return [...here, ...others];
  };
  const add = () => {
    let id = "";
    for (let n = was.length + 1; !id || was.some((rule) => rule.id === id) || edits.withoutRules?.includes(id); n++) id = `rule-${n}`;
    write([...was, { id, label: "New rule", scope: "node", when: conditionOn(termsFor({ scope: "node" })[0]!, null, "="), apply: styled({ scope: "node", apply: {} } as StaticRuleSpec, "color", "semantic.warn") }]);
    setMade(id);
    onOpen(id);
  };
  const buttons = (
    <EditorButtons theme={theme}>
      {[all.length > 0 ? { label: "Add rule", run: add } : null, hasRules(edits) ? { label: "Revert rules", run: () => write(null) } : null]}
    </EditorButtons>
  );
  return (
    <Section heading="Rules" buttons={buttons}
      note={was.length > 1 && <p style={{ margin: 0, color: CHROME[theme].quiet, fontSize: 13, lineHeight: "18px" }}>If several apply, the last one wins.</p>}>
      {rules.map(({ rule, color }, at) => {
        const off = rule.enabled === false;
        const isFixed = (one: StaticRuleSpec | undefined) => one !== undefined && fixedRules.includes(one.id);
        const fixed = isFixed(rule);
        const open = rule.id === opened && !fixed;
        return (
          <Row key={rule.id} theme={theme} title={rule.id} {...(fixed ? {} : { open, onToggle: () => onOpen(open ? null : rule.id) })}
            count={off ? "Off" : (counts.get(rule.id) ?? 0).toLocaleString("en-US")}
            swatch={<RuleSwatch rule={rule} color={color} />}
            editor={open && (
              <RuleEditor key={rule.id} rule={rule} color={color} theme={theme} places={places} termsFor={termsFor} named={rule.id === made} onChange={put}
                seen={(property) => (rule.scope === "edge" ? edges : nodes).map(({ attributes }) => attributes?.[property])}>
                <EditorButtons theme={theme}>
                  {[
                    { label: "Move up", disabled: at === 0 || isFixed(was[at - 1]), run: () => move(at, at - 1) },
                    { label: "Move down", disabled: at === rules.length - 1, run: () => move(at, at + 1) },
                    { label: off ? "Turn on" : "Turn off", run: () => { const { enabled: _, ...on } = rule; put(off ? on : { ...on, enabled: false }); } },
                    { label: "Delete", run: () => { onOpen(null); write(was.filter(({ id }) => id !== rule.id)); } },
                  ]}
                </EditorButtons>
              </RuleEditor>
            )}>
            {rule.label}
          </Row>
        );
      })}
    </Section>
  );
}

function RuleSwatch({ rule: { scope, apply }, color }: { rule: StaticRuleSpec; color: string | undefined }) {
  if (scope === "edge") return <LineSwatch color={color ?? "currentColor"} width={apply.width ?? 2} lineStyle={apply.lineStyle ?? "solid"} opacity={color ? 1 : 0.4} />;
  return <ShapeSwatch shape={apply.shape ?? "circle"} color={color ?? "transparent"} borderColor={color ?? "currentColor"} opacity={1} icon={apply.icon ?? null} />;
}

export interface RuleEditorProps {
  rule: StaticRuleSpec;
  color: string | undefined;
  theme: ThemeMode;
  places: { classes: Named; relationships: Named };
  termsFor: (place: Pick<StaticRuleSpec, "scope" | "class">) => RuleTerm[];
  /** The values of a property on screen. */
  seen: (property: string) => unknown[];
  /** Its name is to be given first. */
  named: boolean;
  onChange: (rule: StaticRuleSpec) => void;
  children?: ReactNode;
}

export function RuleEditor({ rule, color, theme, places, termsFor, seen, named, onChange, children }: RuleEditorProps) {
  const id = useId();
  const { scope, when, apply } = rule;
  const terms = useMemo(() => termsFor(rule), [rule, termsFor]);
  // A rule from elsewhere can test what is not offered here.
  const term = terms.find(({ property }) => property === when.property) ?? { property: when.property, label: when.property, kind: "any", nullable: false, ops: Object.keys(OPS) as ComparisonOp[] };
  const values = useMemo(() => [...new Set(seen(when.property).filter((value) => ["string", "number", "boolean"].includes(typeof value)))], [seen, when.property]);
  const offered = term.kind === "number" || term.kind === "boolean" || when.op === "in" ? [] : values.map(String).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).slice(0, MAX_OFFERED);
  const [nowhere, setNowhere] = useState(false);

  const moveTo = (place: string) => {
    const at = place.indexOf(" ");
    const to = { scope: (at < 0 ? place : place.slice(0, at)) as StaticRuleSpec["scope"], ...(at < 0 ? {} : { class: place.slice(at + 1) }) };
    const there = termsFor(to);
    setNowhere(there.length === 0);
    if (there.length === 0) return;
    const same = there.find(({ property }) => property === when.property);
    const { class: _, ...others } = rule;
    const fits = new Set<string>(["labelAttribute", "mode", "modulate", ...STYLES[to.scope].map(([style]) => style), ...(to.scope === "node" ? ["borderColor"] : [])]);
    onChange({ ...others, ...to, when: same ? when : conditionOn(there[0]!, null, "="), apply: Object.fromEntries(Object.entries(apply).filter(([style]) => fits.has(style))) });
  };
  const settle = (typed: string) => {
    const { value: _, ...others } = when;
    const value = valueOf(typed, term, when.op, values);
    onChange({ ...rule, when: value === undefined ? others : { ...others, value } });
  };
  const set = (style: Style, value: string | number | undefined) => onChange({ ...rule, apply: styled(rule, style, value) });
  const without = (style: Style, label: string) => (
    <button type="button" aria-label={`Remove ${label.toLowerCase()}`} title="Remove" onClick={() => set(style, undefined)} style={{ ...button(theme), marginLeft: "auto", flex: "none" }}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg>
    </button>
  );
  const drawn = (as: StaticRuleApply) => <RuleSwatch rule={{ ...rule, apply: { ...apply, ...as } }} color={color} />;
  const number = (style: "size" | "width" | "opacity", min: number, max: number, step: number) => (
    <Settled id={`${id}${style}`} type="range" min={min} max={Math.max(max, apply[style]!)} step={step} value={String(apply[style])} show={(value) => value} onSettle={(value) => set(style, Number(value))} style={slider(theme)} />
  );
  const control = (style: Style, label: string) => {
    if (style === "icon") {
      return <IconLine key={style} theme={theme} value={apply.icon === NO_ICON ? null : apply.icon!} draw={(icon) => drawn({ icon: icon ?? NO_ICON })} onChoose={(value) => set("icon", value)}>{without(style, label)}</IconLine>;
    }
    const grouped = style === "shape" || style === "lineStyle";
    return (
      <Line key={style} label={label} theme={theme} {...(grouped ? {} : { htmlFor: `${id}${style}` })}>
        {style === "color" && <Settled id={`${id}color`} type="color" value={asHex(color ?? "")} onSettle={(value) => set("color", value)} style={colorInput} />}
        {style === "shape" && <Choice label={label} value={apply.shape!} options={SHAPES} draw={(shape) => drawn({ shape, icon: NO_ICON })} onChoose={(value) => set("shape", value)} theme={theme} />}
        {style === "lineStyle" && <Choice label={label} value={apply.lineStyle!} options={LINES} draw={(lineStyle) => drawn({ lineStyle, width: 2 })} onChoose={(value) => set("lineStyle", value)} theme={theme} />}
        {style === "size" && number("size", 4, 40, 1)}
        {style === "width" && number("width", 0.5, 10, 0.5)}
        {style === "opacity" && number("opacity", 0.1, 1, 0.1)}
        {without(style, label)}
      </Line>
    );
  };
  const rest = STYLES[scope].filter(([style]) => !has(apply, style));
  const policies = MISSING.some(([policy]) => policy === when.missing?.policy) || !when.missing ? MISSING : [...MISSING, [when.missing.policy, when.missing.policy === "treatAs" ? `As ${textOf(when.missing.value)}` : when.missing.policy] as const];
  return (
    <div style={frame}>
      <Line label="Name" htmlFor={`${id}name`} theme={theme}>
        <Settled id={`${id}name`} type="text" value={rule.label} autoFocus={named} onSettle={(value) => { if (value.trim()) onChange({ ...rule, label: value.trim() }); }} style={field(theme)} />
      </Line>
      <Line label="For" htmlFor={`${id}for`} theme={theme}>
        <select id={`${id}for`} value={placeOf(rule)} onChange={(event) => moveTo(event.target.value)} style={field(theme)}>
          <option value="node">All nodes</option>
          <option value="edge">All edges</option>
          {([["Classes", "node", places.classes], ["Relationships", "edge", places.relationships]] as const).map(([heading, of, all]) => (
            <optgroup key={of} label={heading}>
              {(scope === of && rule.class && !all.some(([iri]) => iri === rule.class) ? [...all, [rule.class, rule.class] as const] : all).map(([iri, name]) => <option key={iri} value={placeOf({ scope: of, class: iri })}>{name}</option>)}
            </optgroup>
          ))}
        </select>
      </Line>
      {nowhere && <p role="alert" style={{ margin: 0, fontSize: 13, lineHeight: "18px" }}>This class has no properties to test.</p>}
      <Line label="If" htmlFor={`${id}property`} theme={theme}>
        <select id={`${id}property`} value={when.property} onChange={(event) => onChange({ ...rule, when: conditionOn(terms.find(({ property }) => property === event.target.value)!, null, "=") })} style={field(theme)}>
          {(terms.includes(term) ? terms : [...terms, term]).map(({ property, label }) => <option key={property} value={property}>{label}</option>)}
        </select>
      </Line>
      <Line label="" theme={theme}>
        <select aria-label="Comparison" value={when.op} onChange={(event) => onChange({ ...rule, when: conditionOn(term, when, event.target.value as ComparisonOp) })} style={field(theme)}>
          {(term.ops.includes(when.op) ? term.ops : [...term.ops, when.op]).map((op) => <option key={op} value={op}>{OPS[op]}</option>)}
        </select>
      </Line>
      {needsValue(when.op) && (
        <Line label="" theme={theme}>
          {term.kind === "boolean" && when.op !== "in" ? (
            <select aria-label="Value" value={textOf(when.value)} onChange={(event) => settle(event.target.value)} style={field(theme)}>
              <option value="">Choose a value</option>
              <option value="true">True</option>
              <option value="false">False</option>
            </select>
          ) : (
            <Settled key={when.op === "in" ? "list" : "one"} id={`${id}value`} aria-label="Value" value={textOf(when.value)} onSettle={settle} style={field(theme)}
              placeholder={when.op === "in" ? "Values, separated by commas" : "Value"} {...(offered.length > 0 ? { list: `${id}values` } : {})}
              {...((term.kind === "number" || comparesOrder(when.op)) && when.op !== "in" ? { type: "number", step: "any" } : { type: "text" })} />
          )}
          {offered.length > 0 && <datalist id={`${id}values`}>{offered.map((value) => <option key={value} value={value} />)}</datalist>}
        </Line>
      )}
      {needsValue(when.op) && (term.nullable || when.missing) && (
        <Line label="Missing" htmlFor={`${id}missing`} theme={theme}>
          <select id={`${id}missing`} value={when.missing?.policy ?? "show"} onChange={(event) => onChange({ ...rule, when: { ...when, missing: { policy: event.target.value as MissingPolicy["policy"] } } })} style={field(theme)}>
            {policies.map(([policy, name]) => <option key={policy} value={policy}>{name}</option>)}
          </select>
        </Line>
      )}
      {STYLES[scope].filter(([style]) => has(apply, style)).map(([style, label]) => control(style, label))}
      {rest.length > 0 && (
        <Line label="" theme={theme}>
          <select aria-label="Add a change" value="" onChange={(event) => { const [style, , start] = rest.find(([each]) => each === event.target.value)!; set(style, start); }} style={field(theme)}>
            <option value="" disabled>Add a change</option>
            {rest.map(([style, label]) => <option key={style} value={style}>{label}</option>)}
          </select>
        </Line>
      )}
      {children}
    </div>
  );
}
