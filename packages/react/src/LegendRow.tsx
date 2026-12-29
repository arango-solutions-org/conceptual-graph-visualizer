// A row of the legend, which can open to show an editor, and a section of rows.

import type { ThemeMode } from "@cgv/core";
import type { CSSProperties, ReactNode } from "react";

import { CHROME } from "./chrome.js";

export function Row({ swatch, title, count, open, onToggle, edited = false, theme, editor, children }: {
  swatch: ReactNode;
  title?: string;
  count: string;
  /** With `onToggle`, the row is a button that opens `editor`. */
  open?: boolean;
  onToggle?: () => void;
  edited?: boolean;
  theme: ThemeMode;
  editor?: ReactNode;
  children: ReactNode;
}) {
  const line: CSSProperties = { display: "flex", alignItems: "center", gap: 8, padding: "4px 0" };
  const parts = (
    <>
      <span style={{ display: "flex", justifyContent: "center", width: 24, flex: "none" }}>{swatch}</span>
      <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
        {children}
        {edited && <span style={{ color: CHROME[theme].quiet, fontSize: 13 }}> (edited)</span>}
      </span>
      <span style={{ flex: "none", fontVariantNumeric: "tabular-nums" }}>{count}</span>
    </>
  );
  if (!onToggle) return <li title={title} style={line}>{parts}</li>;
  return (
    <li>
      <button type="button" title={title} aria-expanded={open} onClick={onToggle}
        style={{ ...line, width: "100%", border: 0, borderRadius: 8, background: "transparent", color: "inherit", font: "inherit", textAlign: "left", cursor: "pointer" }}>
        {parts}
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ flex: "none", transform: open ? "rotate(180deg)" : undefined }}>
          <path d="M4 6l4 4l4-4" />
        </svg>
      </button>
      {open && editor}
    </li>
  );
}

export function Section({ heading, note, children, buttons }: { heading: string; note?: ReactNode; children: ReactNode; buttons?: ReactNode }) {
  return (
    <section style={{ marginBottom: 12 }}>
      <h3 style={{ margin: "0 0 4px", fontSize: 13, lineHeight: "18px", fontWeight: 500 }}>{heading}</h3>
      {note}
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>{children}</ul>
      {buttons}
    </section>
  );
}
