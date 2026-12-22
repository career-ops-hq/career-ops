import type { ConfigNode } from "@/lib/config-view.mjs";
import { cn } from "@/lib/cn";
import type { T } from "@/lib/i18n";
import { getT } from "@/lib/i18n/server";

function ValueView({ node, t, nested = false }: { node: ConfigNode; t: T; nested?: boolean }) {
  switch (node.kind) {
    case "scalar":
      return <span className="whitespace-pre-wrap break-words font-mono text-xs [overflow-wrap:anywhere]">{node.value}</span>;
    case "empty":
      return <span className="text-xs text-faint">{t("empty")}</span>;
    case "chips":
      return (
        <div className="flex flex-wrap gap-1.5">
          {node.items.slice(0, 40).map((item, i) => (
            <span key={i} className="max-w-full break-words rounded-full border border-border bg-surface/30 px-2 py-0.5 font-mono text-xs [overflow-wrap:anywhere]">{item}</span>
          ))}
          {node.items.length > 40 && <span className="py-0.5 text-xs text-faint">{t("+{count} more", { count: node.items.length - 40 })}</span>}
        </div>
      );
    case "fields":
      return (
        <dl className={cn("divide-y divide-border", nested && "border-l border-border pl-3")}>
          {node.fields.map(({ key, node: child }) => (
            <div key={key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3 py-2 first:pt-0 last:pb-0">
              <dt className="break-words font-mono text-xs text-muted [overflow-wrap:anywhere]">{key}</dt>
              <dd className="min-w-0"><ValueView node={child} t={t} nested /></dd>
            </div>
          ))}
        </dl>
      );
    case "table":
      return (
        <div className="max-w-full overflow-x-auto rounded-xl border border-border bg-surface/30">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border text-muted">
              <tr>{node.columns.map((column) => <th key={column} scope="col" className="min-w-[8rem] px-3 py-2 align-top font-mono font-medium [overflow-wrap:anywhere]">{column}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-border">
              {node.rows.map((row, i) => (
                <tr key={i}>{row.map((cell, j) => <td key={j} className="px-3 py-2 align-top"><ValueView node={cell} t={t} nested /></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "list":
      return (
        <ul className="space-y-3 border-l border-border pl-3">
          {node.items.map((item, i) => <li key={i} className="min-w-0"><ValueView node={item} t={t} /></li>)}
        </ul>
      );
  }
}

export async function ConfigValueView({ node }: { node: ConfigNode }) {
  const t = await getT();
  return <ValueView node={node} t={t} />;
}
