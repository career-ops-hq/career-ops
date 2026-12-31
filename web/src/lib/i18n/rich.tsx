import { Fragment, type ReactNode } from "react";
import { applyRichParts } from "./rich-core.mjs";

// Rich-text interpolation for translated sentences that carry markup. The whole
// sentence is translated as one string, so each language keeps its own word
// order; markup is re-attached by name:
//
//   rich(t("The scan is <b>free</b>, {n} roles found."), {
//     b: (chunk) => <strong>{chunk}</strong>,
//     n: <span className="tabular-nums">{count}</span>,
//   })
//
// `<name>chunk</name>` calls a function part with the (already translated)
// chunk; `{name}` inserts a node part. Tags do not nest. An unknown name is
// left as literal text so a typo is visible instead of silently dropped.
export type RichPart = ReactNode | ((chunk: string) => ReactNode);

export function rich(text: string, parts: Record<string, RichPart>): ReactNode {
  return <>{applyRichParts(text, parts, (node: ReactNode, key: number) => <Fragment key={key}>{node}</Fragment>)}</>;
}
