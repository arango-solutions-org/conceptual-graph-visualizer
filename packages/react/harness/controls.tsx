// The controls that the arena page's parts share.

import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

type Option<T> = T | readonly [T, string];

export function Select<T extends string>({ label, value, options, onChange, hideLabel = false }: {
  label: string;
  value: T;
  /** Values, or values with the text to show. */
  options: ReadonlyArray<Option<T>>;
  onChange: (value: T) => void;
  hideLabel?: boolean;
}) {
  return (
    <label>
      <span className={hideLabel ? "sr-only" : undefined}>{label}</span>
      <span className="select-box">
        <select className="select" value={value} onChange={(event) => onChange(event.target.value as T)}>
          {options.map((option) => {
            const [key, text] = typeof option === "string" ? [option, option] : option;
            return <option key={key} value={key}>{text}</option>;
          })}
        </select>
        <ChevronDown aria-hidden />
      </span>
    </label>
  );
}

export function IconButton({ label, disabled = false, pressed, small = false, onClick, children }: { label: string; disabled?: boolean; pressed?: boolean; small?: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className={`button icon${small ? " small" : ""}`} aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>{children}</button>;
}
