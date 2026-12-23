// The words for what the core says about a result. Which notices there are, and their order, is
// the core's `graphStatus`.

import { graphStatus, type GraphViewMeta, type RefusalInfo, type StatusNotice } from "@cgv/core";

const list = new Intl.ListFormat("en-US", { type: "conjunction" });

/** One notice as a sentence without its full stop, except a refusal, which is the host's own text. */
export function statusText(notice: StatusNotice): string {
  switch (notice.kind) {
    case "refused":
      return notice.message || (notice.code ? `Refused (${notice.code})` : "Refused");
    case "unread":
      return `Part of this result's status could not be read (${list.format(notice.fields)})`;
    case "failed":
      return notice.sources.length > 0 ? `No answer from ${list.format(notice.sources)}` : "Some sources gave no answer";
    case "withheld":
      return `${notice.count.toLocaleString("en-US")} ${notice.count === 1 ? "source" : "sources"} withheld by policy`;
    case "stale":
      return `Out of date: ${list.format(notice.sources.map(({ source, asOf }) => (asOf ? `${source} (${asOf})` : source)))}`;
    case "truncated":
      return `Showing ${
        notice.total === undefined
          ? `the first ${notice.shown.toLocaleString("en-US")}`
          : `${notice.shown.toLocaleString("en-US")} of ${notice.total.toLocaleString("en-US")}`
      }${notice.reason ? ` (${notice.reason})` : ""}`;
  }
}

export interface StatusLine {
  key: string;
  level: StatusNotice["level"];
  text: string;
}

/** What to show for a result, the most serious first. Empty if the picture is whole. */
export function statusLines(meta?: Partial<GraphViewMeta> | null, refused?: RefusalInfo | null): StatusLine[] {
  try {
    return graphStatus(meta, refused).notices.map((notice, i) => ({ key: `${notice.kind}:${i}`, level: notice.level, text: statusText(notice) }));
  } catch (thrown) {
    // Such as a `meta` that is not JSON. The reason stays off the screen: it may quote what was sent.
    console.error("@cgv/react: the status of this result could not be read", thrown);
    return [{ key: "unread", level: "error", text: "The status of this result could not be read" }];
  }
}
