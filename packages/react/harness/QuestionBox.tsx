// Where someone asks the source: in SPARQL, and in words if it takes them. A question in words
// becomes SPARQL that can be read and changed. The answer takes the place of the graph.

import type { RefusalInfo, ThemeMode } from "@cgv/core";
import { Play, Sparkles, TriangleAlert, X } from "lucide-react";
import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import { GraphStatusBanner } from "../src/index.js";
import type { Questions } from "./source.js";

/** What to say of a query, if there is anything. */
export interface Remark {
  problem?: RefusalInfo;
  note?: string;
  /** What of a question in words is not in its query. */
  missing?: string;
}

const list = new Intl.ListFormat("en-US", { type: "conjunction" });

interface Text {
  words: string;
  sparql: string;
  /** The question that the SPARQL answers: none for an example, and null if the reader wrote or changed it. */
  answers: string | null;
}

export interface Asking extends Text {
  write: (text: Partial<Text>) => void;
  busy: "words" | "sparql" | null;
  said: Remark;
  run: () => void;
  ask: () => void;
  /** Drops the question that has no answer yet. Its answer is not shown when it comes. */
  cancel: () => void;
}

/** What is being asked. It outlives the box, which can be closed. */
export function useAsking<T extends Remark>(questions: Questions | undefined, find: (sparql: string) => Promise<T>, show: (found: T) => Promise<void>): Asking {
  const [text, setText] = useState<Text>({ words: "", sparql: "", answers: "" });
  const [busy, setBusy] = useState<Asking["busy"]>(null);
  const [said, setSaid] = useState<Remark>({});
  const latest = useRef(0);

  const attempt = async (how: "words" | "sparql", translated: () => Promise<{ query: string; unmatched?: string[] }>) => {
    if (busy) return;
    const mine = ++latest.current;
    const current = () => latest.current === mine;
    setBusy(how);
    setSaid({});
    // An example, or the query of another question, would look like the answer to this one.
    if (how === "words") setText((was) => (was.answers === null || was.answers === was.words.trim() ? was : { ...was, sparql: "" }));
    let missing: string | undefined;
    try {
      const { query: sparql, unmatched = [] } = await translated();
      if (!current()) return;
      if (how === "words") setText((was) => ({ ...was, sparql, answers: was.words.trim() }));
      missing = unmatched.length > 0 ? `The query does not use ${list.format(unmatched.map((word) => `"${word}"`))}.` : undefined;
      if (missing) setSaid({ missing });
      const found = await find(sparql);
      if (!current()) return;
      if (!found.problem) await show(found);
      // The source may not know what it left out.
      if (how === "words" && !found.problem && !missing) found.note = ["Check that the SPARQL says what you asked.", ...(found.note ? [found.note] : [])].join(" ");
      if (current()) setSaid({ ...(missing ? { missing } : {}), ...(found.problem ? { problem: found.problem } : {}), ...(found.note ? { note: found.note } : {}) });
    } catch (thrown) {
      if (current()) setSaid({ ...(missing ? { missing } : {}), problem: { code: "FAILED", message: thrown instanceof Error ? thrown.message : String(thrown) } });
    } finally {
      if (current()) setBusy(null);
    }
  };
  return {
    ...text,
    write: (part) => setText((was) => ({ ...was, ...part })),
    busy,
    said,
    run: () => void (text.sparql.trim() && attempt("sparql", async () => ({ query: text.sparql }))),
    ask: () => void (text.words.trim() && attempt("words", () => questions!.translate(text.words.trim()))),
    cancel: () => {
      latest.current += 1;
      setBusy(null);
      setSaid({});
    },
  };
}

export function QuestionBox({ asking, inWords, onClose, theme }: { asking: Asking; inWords: boolean; onClose: () => void; theme: ThemeMode }) {
  const { words, sparql, write, busy, said, run, ask } = asking;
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
      {inWords && (
        <form className="in-words" onSubmit={submit(ask)}>
          <label className="sr-only" htmlFor="words">Question</label>
          <input id="words" className="field" type="text" autoComplete="off" maxLength={2000} placeholder="Ask in words" value={words} readOnly={busy !== null} onChange={(event) => write({ words: event.target.value })} />
          <button type="submit" className="button secondary" disabled={busy !== null || !words.trim()}><Sparkles />{busy === "words" ? "Asking" : "Ask"}</button>
        </form>
      )}
      <form onSubmit={submit(run)}>
        <label htmlFor="sparql">SPARQL</label>
        <textarea id="sparql" className="field" rows={8} spellCheck={false} autoCapitalize="off" autoCorrect="off" maxLength={20000} value={sparql} readOnly={busy !== null} onKeyDown={onKeyDown} onChange={(event) => write({ sparql: event.target.value, answers: null })} />
        <div className="run">
          <button type="submit" className="button secondary" disabled={busy !== null || !sparql.trim()}><Play />{busy === "sparql" ? "Running" : "Run query"}</button>
          <button type="button" className="button" onClick={onClose}><X />Close</button>
          {said.missing && <p className="note missing" role="status"><TriangleAlert aria-hidden />{said.missing}</p>}
          {said.note && <p className="note" role="status">{said.note}</p>}
        </div>
      </form>
      <GraphStatusBanner refused={said.problem ?? null} theme={theme} />
    </section>
  );
}
