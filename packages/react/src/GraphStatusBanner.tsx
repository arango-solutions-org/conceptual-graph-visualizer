// What the picture leaves out: a refusal, sources that failed, were withheld or are out of date,
// and a result cut short. It cannot be dismissed, since the picture stays as incomplete as it was.

import type { GraphViewMeta, RefusalInfo, ThemeMode } from "@cgv/core";
import type { CSSProperties } from "react";

import { CHROME } from "./chrome.js";
import { useCoreReady } from "./core.js";
import { statusLines, type StatusLine } from "./status.js";

export interface GraphStatusBannerProps {
  /** The view's own `meta`; for an arena, `arena.graph?.view.meta`. */
  meta?: Partial<GraphViewMeta> | null;
  /** A refusal that the view does not carry, such as `refused` in the receipt of `arena.apply`. */
  refused?: RefusalInfo | null;
  theme?: ThemeMode;
  className?: string;
  style?: CSSProperties;
}

const ICONS: Record<StatusLine["level"], string> = {
  error: "M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13ZM8 4.75v3.75M8 11.2v.05",
  warning: "M8 2l6.5 11.5h-13ZM8 6.25v3.25M8 11.45v.05",
  info: "M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13ZM8 7.5v3.75M8 4.8v.05",
};

/**
 * Shows nothing for a result that is whole and current. An empty element stays all the same: screen
 * readers announce what changes inside a live region, not one that arrives with its text.
 */
export function GraphStatusBanner({ meta, refused, theme = "light", className, style }: GraphStatusBannerProps) {
  const ready = useCoreReady();
  const lines = ready ? statusLines(meta, refused) : [];
  if (lines.length === 0) return <div aria-live="polite" />;
  return (
    <div className={className} aria-live="polite" aria-label="Result status" role="group" style={{ display: "grid", gap: 8, fontSize: 14, lineHeight: "20px", ...style }}>
      {lines.map(({ key, level, text }) => {
        const colors = CHROME[theme].status[level];
        return (
          <div
            key={key}
            role={level === "error" ? "alert" : undefined}
            data-level={level}
            style={{ display: "flex", gap: 8, padding: "8px 12px", border: `1px solid ${colors.border}`, borderRadius: 8, background: colors.background, color: colors.text }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden style={{ flex: "none", marginTop: 2 }}>
              <path d={ICONS[level]} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{text}</span>
          </div>
        );
      })}
    </div>
  );
}
