// Where someone asks the source: in SPARQL, and in words if it takes them. A question in words
// becomes SPARQL that can be read and changed. The answer takes the place of the graph.

import type { RefusalInfo, ThemeMode } from "@cgv/core";
import { Play, Sparkles, X } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent } from "react";

import { GraphStatusBanner } from "../src/index.js";
import type { Questions } from "./source.js";

export interface Draft {
  words: string;
  sparql: string;
}

export function QuestionBox({ questions, draft, onDraft, onRun, onClose, theme }: {
  questions: Questions;
  /** What was written so far. It outlives the box, which can be closed. */
  draft: Draft;
  onDraft: (draft: Draft) => void;
  /** Shows the answer. Resolves to what to say of the query, if there is anything. */
  onRun: (sparql: string) => Promise<{ problem?: RefusalInfo; note?: string }>;
  onClose: () => void;
  theme: ThemeMode;
}) {
  const [busy, setBusy] = useState<"words" | "sparql" | null>(null);
  const [said, setSaid] = useState<{ problem?: RefusalInfo; note?: string }>({});

  const attempt = async (how: "words" | "sparql", work: () => Promise<{ problem?: RefusalInfo; note?: string }>) => {
    if (busy) return;
    setBusy(how);
    setSaid({});
    try {
      setSaid(await work());
    } catch (thrown) {
      setSaid({ problem: { code: "FAILED", message: thrown instanceof Error ? thrown.message : String(thrown) } });
    } finally {
      setBusy(null);
    }
  };
  const run = () => void (draft.sparql.trim() && attempt("sparql", () => onRun(draft.sparql)));
  const ask = () => void (draft.words.trim() && attempt("words", async () => {
    const sparql = await questions.translate(draft.words.trim());
    onDraft({ ...draft, sparql });
    return onRun(sparql);
  }));
  const submit = (how: () => void) => (event: FormEvent) => {
    event.preventDefault();
    how();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      run();
    }
  };

  return (
    <section className="question" aria-label="Ask" aria-busy={busy !== null}>
      {questions.words && (
        <form className="in-words" onSubmit={submit(ask)}>
          <label className="sr-only" htmlFor="words">Question</label>
          <input id="words" className="field" type="text" autoComplete="off" maxLength={2000} placeholder="Ask in words" value={draft.words} readOnly={busy !== null} onChange={(event) => onDraft({ ...draft, words: event.target.value })} />
          <button type="submit" className="button secondary" disabled={busy !== null || !draft.words.trim()}><Sparkles />{busy === "words" ? "Asking" : "Ask"}</button>
        </form>
      )}
      <form onSubmit={submit(run)}>
        <label htmlFor="sparql">SPARQL</label>
        <textarea id="sparql" className="field" rows={8} spellCheck={false} autoCapitalize="off" autoCorrect="off" maxLength={20000} value={draft.sparql} readOnly={busy !== null} onKeyDown={onKeyDown} onChange={(event) => onDraft({ ...draft, sparql: event.target.value })} />
        <div className="run">
          <button type="submit" className="button secondary" disabled={busy !== null || !draft.sparql.trim()}><Play />{busy === "sparql" ? "Running" : "Run query"}</button>
          <button type="button" className="button" onClick={onClose}><X />Close</button>
          {said.note && <p className="note" role="status">{said.note}</p>}
        </div>
      </form>
      <GraphStatusBanner refused={said.problem ?? null} theme={theme} />
    </section>
  );
}
