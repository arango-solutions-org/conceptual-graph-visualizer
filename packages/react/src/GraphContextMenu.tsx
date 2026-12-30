// The menu that a right-click on the graph opens: the host's own commands, then what the
// ontology lets a node of its class expand to, then the actions declared for its type. The last
// two are `buildContextMenu`'s answer. The menu runs nothing itself: it says what was chosen.

import { buildContextMenu, type ConceptualActionDef, type ContextMenuContext, type ContextMenuItem, type OntologyModel, type ThemeMode } from "@cgv/core";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

import { CHROME } from "./chrome.js";
import { useCoreReady } from "./core.js";

/** What the menu is for: `buildContextMenu`'s own context. Several nodes get what they share. */
export type GraphMenuContext = ContextMenuContext;

/** One of the host's own commands, such as "Collapse". */
export interface GraphMenuCommand {
  id: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  /** Shown when the pointer rests on a disabled command. */
  disabledReason?: string;
  /** For one of several to choose from: whether it is the one in use, which gets a tick. */
  checked?: boolean;
  /** Sets it apart, under this heading, with the commands beside it that name the same one. */
  group?: string;
  run: () => void;
}

export interface GraphContextMenuProps {
  /** Where it was asked for, in pixels from the window's top left, as `onContextMenu` gives it. */
  at: { x: number; y: number };
  context: GraphMenuContext;
  ontology: OntologyModel;
  /** The actions a type may offer; those for other types are left out. */
  actions?: readonly ConceptualActionDef[];
  /** The host's own commands, listed first. */
  commands?: readonly GraphMenuCommand[];
  /** Changes an expand entry or an action before it is listed, or leaves it out with null. */
  refine?: (item: ContextMenuItem) => ContextMenuItem | null;
  /** An expand entry or an action was chosen. Its `propertyIri` or `id` says which. */
  onChoose: (item: ContextMenuItem) => void;
  /** Chosen, dismissed, or overtaken by a scroll or a resize: take the menu away. */
  onClose: () => void;
  /** Sets the actions apart under this heading. Without it only a line does. */
  actionsTitle?: string;
  /** Shown before each action. */
  actionIcon?: ReactNode;
  /** Names what the menu is for, on its first line. */
  title?: string;
  theme?: ThemeMode;
  className?: string;
  style?: CSSProperties;
}

/** The space kept between the menu and the edge of the window. */
const MARGIN = 8;

/** One list for every render, so that what is offered is not worked out again at each of them. */
const NO_ACTIONS: readonly ConceptualActionDef[] = [];

type Row = Omit<GraphMenuCommand, "id"> & { key: string };

const ROW: CSSProperties = {
  display: "flex", alignItems: "center", gap: 8, minHeight: 32, padding: "6px 8px", borderRadius: 8,
  whiteSpace: "nowrap", userSelect: "none",
};

const HEADING: CSSProperties = { padding: "6px 8px", fontSize: 13, lineHeight: "18px" };

const TICK = (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 8.5l3.5 3.5l6.5-8" />
  </svg>
);

export function GraphContextMenu({
  at, context, ontology, actions = NO_ACTIONS, commands = [], refine, onChoose, onClose, actionsTitle, actionIcon, title, theme = "light", className, style,
}: GraphContextMenuProps) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState({ left: 0, top: 0 });
  const id = useId();

  const ready = useCoreReady();
  // Until the core is loaded, the host's own commands are all there is.
  const offered = useMemo(() => (ready ? buildContextMenu(ontology, actions, context) : []), [ready, ontology, actions, context]);
  const listed = offered.flatMap((item) => (refine ? (refine(item) ?? []) : item));
  const rowOf = (item: ContextMenuItem): Row => ({ ...item, key: `${item.kind}:${item.id}`, run: () => onChoose(item) });
  const own: Row[][] = [];
  commands.forEach((command, k) => {
    if (k === 0 || command.group !== commands[k - 1]!.group) own.push([]);
    own.at(-1)!.push({ ...command, key: `command:${command.id}` });
  });
  const sections: Row[][] = [
    ...own,
    listed.filter((item) => item.kind === "expand").map(rowOf),
    listed.filter((item) => item.kind === "action").map((item) => ({ ...rowOf(item), ...(actionIcon ? { icon: actionIcon } : {}), ...(actionsTitle ? { group: actionsTitle } : {}) })),
  ].filter((rows) => rows.length > 0);
  const rows = sections.flat();
  const withIcons = rows.some((row) => row.icon || row.checked !== undefined);

  // Beside the pointer, but inside the window.
  useLayoutEffect(() => {
    if (!box.current) return;
    const { width, height } = box.current.getBoundingClientRect();
    const fit = (from: number, size: number, room: number) => Math.max(MARGIN, Math.min(from, room - size - MARGIN));
    setPlace({ left: fit(at.x, width, window.innerWidth), top: fit(at.y, height, window.innerHeight) });
  }, [at.x, at.y, rows.length]);

  useEffect(() => {
    setActive(-1);
    const before = document.activeElement;
    const menu = box.current;
    menu?.focus({ preventScroll: true });
    return () => {
      // Back to where the keyboard was, unless someone has moved on since.
      const now = document.activeElement;
      if (before instanceof HTMLElement && before.isConnected && (now === menu || now === document.body || now === null)) before.focus({ preventScroll: true });
    };
  }, [at.x, at.y]);

  useEffect(() => {
    const dismiss = () => close.current();
    const outside = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("wheel", outside, { capture: true, passive: true });
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("wheel", outside, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, []);

  useEffect(() => {
    if (active >= 0) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, id]);

  if (rows.length === 0) return null;

  const choose = (row: Row | undefined) => {
    if (!row || row.disabled) return;
    onClose();
    row.run();
  };
  /** The next command that can be chosen, going round at either end. */
  const step = (from: number, by: 1 | -1): number => {
    for (let k = 1; k <= rows.length; k++) {
      const next = (((from + by * k) % rows.length) + rows.length) % rows.length;
      if (!rows[next]!.disabled) return next;
    }
    return -1;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "ArrowDown") setActive(step(active, 1));
    else if (event.key === "ArrowUp") setActive(step(active < 0 ? rows.length : active, -1));
    else if (event.key === "Home") setActive(step(-1, 1));
    else if (event.key === "End") setActive(step(rows.length, -1));
    else if (event.key === "Enter" || event.key === " ") choose(rows[active]);
    else if (event.key === "Escape" || event.key === "Tab") onClose();
    else if (event.key.length === 1) {
      const order = rows.map((_, k) => (active + 1 + k) % rows.length);
      const found = order.find((k) => !rows[k]!.disabled && rows[k]!.label.toLowerCase().startsWith(event.key.toLowerCase()));
      if (found !== undefined) setActive(found);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const colors = CHROME[theme];
  let index = 0;
  return (
    <div
      ref={box}
      role="menu"
      aria-label={title ?? "Graph menu"}
      aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
      tabIndex={-1}
      className={className}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      onPointerLeave={() => setActive(-1)}
      style={{
        position: "fixed", ...place, zIndex: 1000, boxSizing: "border-box", minWidth: 192, maxWidth: `min(320px, calc(100vw - ${2 * MARGIN}px))`,
        maxHeight: `calc(100vh - ${2 * MARGIN}px)`, overflowY: "auto", padding: 4, borderRadius: 8, outline: "none",
        border: `1px solid ${colors.menuBorder}`, background: colors.hoverBox, color: colors.label, boxShadow: colors.menuShadow,
        fontSize: 14, lineHeight: "20px", ...style,
      }}
    >
      {title && (
        <div role="presentation" title={title} style={{ ...HEADING, color: colors.edgeLabel, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {title}
        </div>
      )}
      {sections.map((section, s) => (
        <div key={section[0]!.key} role="group" aria-label={section[0]!.group}>
          {(s > 0 || title) && <div role="separator" style={{ height: 1, margin: "4px -4px", background: colors.menuBorder }} />}
          {section[0]!.group && <div role="presentation" style={{ ...HEADING, color: colors.edgeLabel }}>{section[0]!.group}</div>}
          {section.map((row) => {
            const k = index++;
            return (
              <div
                key={row.key}
                id={`${id}-${k}`}
                role={row.checked === undefined ? "menuitem" : "menuitemradio"}
                aria-checked={row.checked}
                aria-disabled={row.disabled || undefined}
                title={row.disabled ? row.disabledReason : undefined}
                onPointerMove={() => setActive(row.disabled ? -1 : k)}
                onClick={() => choose(row)}
                style={{ ...ROW, cursor: "default", ...(k === active ? { background: colors.menuActive, color: colors.menuActiveText } : {}), opacity: row.disabled ? 0.5 : 1 }}
              >
                {withIcons && <span aria-hidden style={{ display: "flex", flex: "none", width: 16, height: 16 }}>{row.checked ? TICK : row.icon}</span>}
                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{row.label}</span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
