// The controls that the arena page's parts share.

import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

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

export function IconButton({ label, disabled = false, pressed, small = false, onClick, children }: { label: string; disabled?: boolean; pressed?: boolean; small?: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className={`button icon${small ? " small" : ""}`} aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>{children}</button>;
}
