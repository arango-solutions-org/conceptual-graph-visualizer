// Which theme the page uses, and what can be done with it: save the changes made in the legend, copy,
// rename, use it first, save it as a file, open one, delete.

import type { Theme, ValidationDiagnostic } from "@cgv/core";
import { Copy, Download, FolderOpen, Pencil, Star, Trash2 } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import type { ThemeEntry, Themes } from "../src/index.js";
import { IconButton, Select } from "./controls.js";

function download(name: string, theme: Theme): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(theme, null, 2) + "\n"], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").toLowerCase() || "graph"}.theme.json`;
  link.click();
  URL.revokeObjectURL(url);
}

/** What is being done to a theme and wants an answer first. */
type Open = { id: string } & (
  /** `then` is what waits for it. */
  | { task: "copy" | "rename"; label: string; description: string; then?: () => void }
  | { task: "delete" }
  /** Changes are not saved, and another theme is asked for. */
  | { task: "leave"; then: () => void }
);

/** What cannot be used, and why. */
function Unused({ parts, one, more }: { parts: readonly ValidationDiagnostic[]; one: string; more: string }) {
  if (parts.length === 0) return null;
  return (
    <details>
      <summary>{parts.length === 1 ? one : `${parts.length.toLocaleString("en-US")} ${more}`}</summary>
      <ul>{parts.map(({ path, code, message }) => <li key={path + code}>{message}</li>)}</ul>
    </details>
  );
}

export function ThemeCard({ themes }: { themes: Themes }) {
  const { all, current, opened, carried, defaultId, modified, problem } = themes;
  const [asked, setOpen] = useState<Open | null>(null);
  // Undo can bring another theme in the meantime.
  const open = asked?.id === current.id ? asked : null;
  const file = useRef<HTMLInputElement>(null);
  const isFirst = (id: string) => id === (defaultId ?? all[0]!.id);
  const fixed = current.provided || current.deleted;
  const described = current.theme.spec.description;
  const setAside = opened?.setAside ?? [];
  const count = themes.queries.all.length;

  const naming = open?.task === "copy" || open?.task === "rename" ? open : null;
  const askName = (then?: () => void) => setOpen({ id: current.id, task: "copy", label: `Copy of ${current.name}`, description: described ?? "", ...(then ? { then } : {}) });
  /** Saves the changes, under a new name if they cannot go into this theme. */
  const keep = (then?: () => void) => {
    if (fixed) return askName(then);
    setOpen(null);
    void themes.save().then((done) => { if (done) then?.(); });
  };
  /** Does what puts another theme in the place of this one, if its changes may go. */
  const leave = (then: () => void) => {
    if (modified) return setOpen({ id: current.id, task: "leave", then });
    setOpen(null);
    then();
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!naming) return;
    const name = { label: naming.label.trim(), description: naming.description.trim() };
    void (naming.task === "copy" ? themes.copy(name) : themes.rename(current.id, name)).then((done) => {
      if (!done) return;
      setOpen(null);
      naming.then?.();
    });
  };
  const nameOf = ({ id, name, deleted }: ThemeEntry) => {
    const marks = [...(deleted ? ["deleted"] : isFirst(id) ? ["default"] : []), ...(id === current.id && modified ? ["edited"] : [])];
    return marks.length > 0 ? `${name} (${marks.join(", ")})` : name;
  };
  return (
    <section className="card theme" aria-label="Theme">
      <h2>Theme</h2>
      <Select label="Theme" hideLabel value={current.id} options={all.map((entry) => [entry.id, nameOf(entry)] as const)}
        onChange={(id) => leave(() => void themes.choose(id))} />
      {described && <p className="quiet">{described}</p>}
      <div className="tools">
        <IconButton small label="Copy theme" onClick={() => askName()}><Copy /></IconButton>
        <IconButton small label="Rename theme" disabled={fixed} onClick={() => setOpen({ id: current.id, task: "rename", label: current.name, description: described ?? "" })}><Pencil /></IconButton>
        <IconButton small label="Use as default" pressed={isFirst(current.id)} disabled={isFirst(current.id) || current.deleted} onClick={() => void themes.setDefault(current.id === all[0]!.id ? null : current.id)}><Star /></IconButton>
        <IconButton small label="Export theme" onClick={() => download(current.name, themes.whole())}><Download /></IconButton>
        <IconButton small label="Import theme" onClick={() => leave(() => file.current?.click())}><FolderOpen /></IconButton>
        <IconButton small label="Delete theme" disabled={fixed} onClick={() => setOpen({ id: current.id, task: "delete" })}><Trash2 /></IconButton>
        <input ref={file} type="file" accept=".json,application/json" hidden aria-label="Theme file" onChange={(event) => {
          const chosen = event.target.files?.[0];
          // So that the same file can be chosen again.
          event.target.value = "";
          setOpen(null);
          if (chosen) void chosen.text().then(themes.add);
        }} />
      </div>
      {modified && !open && (
        <div className="tools">
          <button type="button" className="button small secondary" onClick={() => keep()}>{fixed ? "Save as new theme" : "Save changes"}</button>
          <button type="button" className="button small" onClick={themes.discard}>Discard</button>
        </div>
      )}
      {open?.task === "leave" && (
        <div role="alertdialog" aria-label="Changes not saved" onKeyDown={(event) => { if (event.key === "Escape") setOpen(null); }}>
          <p>Save the changes to "{current.name}"?</p>
          <div className="tools">
            <button type="button" autoFocus className="button small secondary" onClick={() => keep(open.then)}>Save</button>
            <button type="button" className="button small" onClick={() => { setOpen(null); open.then(); }}>Discard</button>
            <button type="button" className="button small" onClick={() => setOpen(null)}>Cancel</button>
          </div>
        </div>
      )}
      {naming && (
        <form onSubmit={save} onKeyDown={(event) => { if (event.key === "Escape") setOpen(null); }}>
          <label>Name<input className="field" type="text" autoFocus required maxLength={80} value={naming.label} onChange={(event) => setOpen({ ...naming, label: event.target.value })} /></label>
          <label>Description<input className="field" type="text" maxLength={200} value={naming.description} onChange={(event) => setOpen({ ...naming, description: event.target.value })} /></label>
          <div className="tools">
            <button type="submit" className="button small secondary" disabled={!naming.label.trim()}>{naming.task === "copy" ? "Save copy" : "Rename"}</button>
            <button type="button" className="button small" onClick={() => setOpen(null)}>Cancel</button>
          </div>
        </form>
      )}
      {open?.task === "delete" && !fixed && (
        <div role="alertdialog" aria-label="Delete theme" onKeyDown={(event) => { if (event.key === "Escape") setOpen(null); }}>
          <p>Delete "{current.name}"{count > 0 && ` and its ${count === 1 ? "saved query" : `${count.toLocaleString("en-US")} saved queries`}`}? This cannot be undone.</p>
          <div className="tools">
            <button type="button" autoFocus className="button small destructive" onClick={() => { setOpen(null); void themes.remove(current.id); }}><Trash2 />Delete</button>
            <button type="button" className="button small" onClick={() => setOpen(null)}>Cancel</button>
          </div>
        </div>
      )}
      {problem && <p className="problem" role="alert">{problem}</p>}
      <Unused parts={setAside} one="1 part does not fit" more="parts do not fit" />
      <Unused parts={carried?.setAside ?? []} one="1 style of the ontology is not used" more="styles of the ontology are not used" />
    </section>
  );
}
