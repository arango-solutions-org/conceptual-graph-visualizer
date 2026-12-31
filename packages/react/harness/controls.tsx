// The controls that the arena page's parts share.

import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

type Option<T> = T | readonly [T, string];
/** Options under a heading. */
interface Group<T> {
  group: string;
  options: ReadonlyArray<Option<T>>;
}

export function Select<T extends string>({ label, value, options, onChange, hideLabel = false }: {
  label: string;
  value: T;
  /** Values, or values with the text to show. */
  options: ReadonlyArray<Option<T> | Group<T>>;
  onChange: (value: T) => void;
  hideLabel?: boolean;
}) {
  const shown = (option: Option<T>) => {
    const [key, text] = typeof option === "string" ? [option, option] : option;
    return <option key={key} value={key}>{text}</option>;
  };
  return (
    <label>
      <span className={hideLabel ? "sr-only" : undefined}>{label}</span>
      <span className="select-box">
        <select className="select" value={value} onChange={(event) => onChange(event.target.value as T)}>
          {options.map((option) => (typeof option === "object" && "group" in option
            ? <optgroup key={`group ${option.group}`} label={option.group}>{option.options.map(shown)}</optgroup>
            : shown(option)))}
        </select>
        <ChevronDown aria-hidden />
      </span>
    </label>
  );
}

/** The panel's width in pixels, unless the reader has moved its border. The graph keeps at least as much as the panel has at first. */
const PANEL = { usual: 344, least: 280, step: 24 };
const WIDTH_KEY = "cgv.panel-width";

/** How wide the panel beside the graph is. It is remembered in this browser. */
export function usePanelWidth() {
  const [width, setWidth] = useState(() => {
    try {
      return Number(localStorage.getItem(WIDTH_KEY)) || PANEL.usual;
    } catch {
      return PANEL.usual;
    }
  });
  // What is remembered can be from a wider window. In one that is wide enough again, it counts again.
  const [limit, setLimit] = useState(most);
  useEffect(() => {
    const onResize = () => setLimit(most());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return [Math.max(PANEL.least, Math.min(width, limit)), (to: number) => {
    const next = Math.round(Math.max(PANEL.least, Math.min(to, most())));
    setWidth(next);
    try {
      localStorage.setItem(WIDTH_KEY, String(next));
    } catch {
      // Only the next visit starts with the usual width.
    }
  }] as const;
}
const most = () => Math.max(PANEL.least, window.innerWidth - PANEL.usual);

/** The border between the graph and the panel on its right. Dragged or moved with the arrow keys; a double click resets it. */
export function PanelBorder({ width, onChange }: { width: number; onChange: (width: number) => void }) {
  /** How far from the border it was taken, so that it does not jump to the pointer. */
  const off = useRef(0);
  const follow = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) onChange(window.innerWidth - event.clientX + off.current);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const to = event.key === "ArrowLeft" ? width + PANEL.step : event.key === "ArrowRight" ? width - PANEL.step : event.key === "Home" ? most() : event.key === "End" ? PANEL.least : null;
    if (to === null) return;
    event.preventDefault();
    onChange(to);
  };
  return (
    <div className="panel-border" role="separator" aria-orientation="vertical" aria-label="Panel width" title="Drag to resize" tabIndex={0}
      aria-valuenow={width} aria-valuemin={PANEL.least} aria-valuemax={most()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        off.current = width - (window.innerWidth - event.clientX);
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={follow} onDoubleClick={() => onChange(PANEL.usual)} onKeyDown={onKeyDown} />
  );
}

export function IconButton({ label, disabled = false, pressed, small = false, onClick, children }: { label: string; disabled?: boolean; pressed?: boolean; small?: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className={`button icon${small ? " small" : ""}`} aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>{children}</button>;
}
