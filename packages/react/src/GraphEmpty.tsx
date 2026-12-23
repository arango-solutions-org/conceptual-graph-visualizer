// What stands in place of a canvas with no nodes. Apart from the canvas, which cannot be loaded
// without WebGL.

import type { GraphViewMeta, RefusalInfo } from "@cgv/core";
import type { CSSProperties } from "react";

import { statusLines } from "./status.js";

/** After a refusal or a failure, that is shown: it must not read as "there is nothing". */
export function GraphEmpty({ meta, refused, message, className, style }: {
  meta: GraphViewMeta | undefined;
  refused?: RefusalInfo | null | undefined;
  message: string;
  className?: string | undefined;
  style?: CSSProperties | undefined;
}) {
  const lines = message === "" ? [] : statusLines(meta, refused);
  return (
    <div className={className} style={style} role={lines[0]?.level === "error" ? "alert" : "status"}>
      {lines.length > 0 ? lines.map(({ key, text }) => <div key={key}>{text}</div>) : message}
    </div>
  );
}
