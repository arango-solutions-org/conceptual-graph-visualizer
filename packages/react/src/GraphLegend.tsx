// The legend beside the canvas: each class on screen with its colour and shape, then the
// unknown and unclassed counts so grey is always explained, then the relationships and the
// rules that changed something. With `editing`, a class or relationship opens to be changed, and all
// rules are there.

import { editStyle, getLegalPropertiesForClass, hasStyle, styleSettings, type DisplaySpec, type GraphEdge, type OntologyModel, type SpecLayer, type StyleSetting, type ThemeMode, type GraphNode } from "@cgv/core";
import { useMemo, useState, type CSSProperties } from "react";

import type { ResolvedGraph } from "./graph.js";
import { CHROME } from "./chrome.js";
import { useCoreReady } from "./core.js";
import { countText, edgesDrawnAs, legendRows, nodesDrawnAs } from "./legend.js";
import { ClassEditor, EditorButtons, RelationshipEditor } from "./LegendEditor.js";
import { Row, Section } from "./LegendRow.js";
import { RuleSection } from "./LegendRules.js";
import { LineSwatch, ShapeSwatch } from "./swatches.js";

export { ShapeSwatch } from "./swatches.js";

export interface LegendEditing {
  /** What is drawn now, with `edits` in it. */
  spec: DisplaySpec;
  /** The changes so far, such as `useThemes` keeps: the last layer of `spec`. */
  edits: SpecLayer;
  /** A class, a relationship or the rules were changed, or set back. */
  onEdit: (change: (edits: SpecLayer) => SpecLayer) => void;
  /** Someone asked for all nodes of a class, or all edges of a relationship, that are drawn. */
  onSelect?: (ids: { nodes: string[] } | { edges: string[] }) => void;
  /** An edge as you hold it. The graph of `useGraphArena` has the ids of its edges only. */
  edgeOf?: (id: string) => GraphEdge | undefined;
  /** The same for a node. Its values are offered to compare with in a rule. */
  nodeOf?: (id: string) => GraphNode | undefined;
  /** The ids of all rules in your own spec, below the theme. They are listed, and not to be changed. Empty for none. */
  fixedRules: readonly string[];
}

export interface GraphLegendProps {
  /** From `useConceptualGraph` or `useGraphArena`. Null renders nothing. */
  graph: ResolvedGraph | null;
  /** Gives classes and properties their labels; without it their IRIs are shown. */
  ontology?: OntologyModel | null;
  /** Lets the reader change how classes and relationships look, and the rules. Needs `ontology`. */
  editing?: LegendEditing;
  className?: string;
  style?: CSSProperties;
}

type Opened = { kind: "classes" | "relationships" | "rules"; iri: string };

export function GraphLegend({ graph, ontology = null, editing, className, style }: GraphLegendProps) {
  const ready = useCoreReady();
  const [opened, setOpened] = useState<Opened | null>(null);
  const theme: ThemeMode = graph?.columns.theme ?? "light";
  const level = graph?.columns.abstractionLevel;
  const edgeOf = editing?.edgeOf;
  const isOpen = (kind: Opened["kind"], iri: string) => opened?.kind === kind && opened.iri === iri;
  const settings = useMemo(
    () => {
      if (!ready || !editing || !ontology || !graph) return null;
      try {
        return styleSettings(editing.spec, ontology, { theme, ...(level ? { abstractionLevel: level } : {}), ...(opened && opened.kind !== "rules" ? { [opened.kind]: [opened.iri] } : {}) });
      } catch {
        // A spec that the core refuses. The hook that draws it says why, and may still have the graph from before.
        return null;
      }
    },
    [graph !== null, ready, editing?.spec, ontology, theme, level, opened],
  );
  /** What the edges of the open relationship have, by any of which they can be labelled. */
  const carried = useMemo(() => {
    if (opened?.kind !== "relationships" || !graph) return [];
    return [...new Set(graph.view.edges.map((edge) => edgeOf?.(edge.id) ?? edge).flatMap((edge) => (edge.property === opened.iri ? Object.keys(edge.attributes ?? {}) : [])))].sort();
  }, [graph, opened, edgeOf]);
  if (!graph) return null;
  const rows = legendRows(graph.columns.legend, ontology);
  const grey = (entry: { color: string }) => (
    <ShapeSwatch shape="circle" color={entry.color} borderColor={entry.color} opacity={1} />
  );
  const nameOf = (iri: string) => ontology?.classes.find((each) => each.iri === iri)?.label || iri;
  const labelOf = (iri: string) => ontology?.properties.find((each) => each.iri === iri)?.label || iri;
  const row = (kind: "classes" | "relationships", iri: string, count: number) => {
    if (!editing || !ontology || !ready) return {};
    const { edits, onEdit, onSelect } = editing;
    const edited = hasStyle(edits, kind, iri);
    const from = (setting: StyleSetting<unknown>) => (setting.from !== undefined && setting.from !== iri ? nameOf(setting.from) : null);
    const buttons = (
      <EditorButtons theme={theme}>
        {[
          onSelect && count > 0 ? { label: `Select ${count.toLocaleString("en-US")}`, run: () => onSelect(kind === "classes" ? { nodes: nodesDrawnAs(graph, iri) } : { edges: edgesDrawnAs(graph, iri, edgeOf) }) } : null,
          edited ? { label: "Revert", run: () => onEdit((was) => editStyle(was, kind, iri, null)) } : null,
        ]}
      </EditorButtons>
    );
    const of = settings?.[kind][iri];
    const about = { theme, from, children: buttons };
    return {
      open: isOpen(kind, iri),
      onToggle: () => setOpened(isOpen(kind, iri) ? null : { kind, iri }),
      edited,
      editor: !of ? null : "shape" in of
        ? <ClassEditor settings={of} onChange={(style) => onEdit((was) => editStyle(was, "classes", iri, style))}
            names={getLegalPropertiesForClass(ontology, iri).filter((each) => each.kind === "datatype").map((each) => [each.iri, each.label || each.iri] as const)} {...about} />
        : <RelationshipEditor settings={of} onChange={(style) => onEdit((was) => editStyle(was, "relationships", iri, style))}
            names={carried.map((each) => [each, labelOf(each)] as const)} {...about} />,
    };
  };
  return (
    <div className={className} style={{ color: CHROME[theme].label, fontSize: 14, lineHeight: "20px", ...style }} aria-label="Graph legend">
      {(rows.classes.length > 0 || rows.unknownClass || rows.noClass) && (
        <Section heading="Classes">
          {rows.classes.map((c) => (
            <Row key={c.iri} theme={theme} title={c.iri} count={countText(c)} {...row("classes", c.iri, c.count)}
              swatch={<ShapeSwatch shape={c.shape} color={c.color} borderColor={c.borderColor} opacity={c.opacity} icon={c.icon} />}>
              {c.label}
              {c.proposed && ` (proposed, ${Math.round(c.confidence * 100)}%)`}
            </Row>
          ))}
          {rows.unknownClass && (
            <Row theme={theme} title={rows.unknownClass.classes.join("\n")} count={countText(rows.unknownClass)} swatch={grey(rows.unknownClass)}>
              Unknown class
            </Row>
          )}
          {rows.noClass && <Row theme={theme} count={countText(rows.noClass)} swatch={grey(rows.noClass)}>No class</Row>}
        </Section>
      )}
      {rows.relationships.length > 0 && (
        <Section heading="Relationships">
          {rows.relationships.map((r) => (
            <Row key={r.property ?? ""} theme={theme} title={r.property ?? undefined} count={countText(r)} {...(r.property === null ? {} : row("relationships", r.property, r.count))}
              swatch={<LineSwatch color={r.color} width={r.width} lineStyle={r.lineStyle} opacity={r.opacity} arrow={r.arrow} />}>
              {r.label}
            </Row>
          ))}
        </Section>
      )}
      {editing && ontology && settings ? (
        <RuleSection graph={graph} ontology={ontology} editing={editing} rules={settings.rules} drawn={rows.relationships} theme={theme}
          opened={opened?.kind === "rules" ? opened.iri : null} onOpen={(id) => setOpened(id === null ? null : { kind: "rules", iri: id })} />
      ) : rows.rules.length > 0 && (
        <Section heading="Rules applied">
          {rows.rules.map((r) => (
            <Row key={`${r.scope}:${r.id}`} theme={theme} title={r.id} count={String(r.count)}
              swatch={
                r.scope === "edge"
                  ? <LineSwatch color={r.color ?? "currentColor"} width={2} lineStyle="solid" opacity={r.color ? 1 : 0.4} />
                  : <ShapeSwatch shape="circle" color={r.color ?? "transparent"} borderColor={r.color ?? "currentColor"} opacity={1} icon={r.icon} />
              }>
              {r.label}
            </Row>
          ))}
        </Section>
      )}
    </div>
  );
}
