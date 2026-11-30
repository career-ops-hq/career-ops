import { buildPipelineSankey, layoutSankey } from "@/lib/pipeline-sankey.mjs";
import { cn } from "@/lib/cn";

const TONE_NODE: Record<string, string> = {
  success: "fill-emerald-500",
  danger: "fill-red-400",
  info: "fill-sky-500",
  warn: "fill-amber-400",
  muted: "fill-zinc-400 dark:fill-zinc-500",
  neutral: "fill-brand",
};

const TONE_LINK: Record<string, string> = {
  success: "fill-emerald-500/30",
  danger: "fill-red-400/30",
  info: "fill-sky-500/30",
  warn: "fill-amber-400/30",
  muted: "fill-zinc-400/30",
  neutral: "fill-brand/30",
};

type AppRow = { n: string; status: string };
type LogRow = { num: number; from: string; to: string };

export function PipelineSankey({
  applications,
  statusLog,
}: {
  applications: AppRow[];
  statusLog: LogRow[];
}) {
  if (applications.length === 0) return null;

  const graph = buildPipelineSankey(applications, statusLog);
  const layout = layoutSankey(graph, { width: 920, height: 440, padding: { top: 24, right: 188, bottom: 24, left: 100 } });
  const toneById = new Map(layout.nodes.map((n) => [n.id, n.tone]));
  const labelById = new Map(graph.nodes.map((n) => [n.id, n.label]));
  // Label placement: try a few spots around each node and keep the first whose
  // text box clears every flow band (sampled along the band curves), falling
  // back to the least-overlapping one. Sinks prefer the right, sources the
  // left, through-nodes the gap just above the node.
  const bandSamples = layout.links.flatMap((link) => {
    // d = "M x0,sy0 C mx,sy0 mx,ty0 x1,ty0 …" (see layoutSankey)
    const m = /^M([\d.-]+),([\d.-]+) C([\d.-]+),[\d.-]+ [\d.-]+,[\d.-]+ ([\d.-]+),([\d.-]+)/.exec(link.d);
    if (!m) return [];
    const [x0, sy, mx, x1, ty] = m.slice(1).map(Number);
    const pts: { x: number; top: number; bottom: number }[] = [];
    for (let i = 0; i <= 32; i++) {
      const t = i / 32;
      const u = 1 - t;
      const x = x0 * u * u * u + 3 * mx * t * u * (u + t) + x1 * t * t * t;
      const top = sy + (ty - sy) * t * t * (3 - 2 * t);
      pts.push({ x, top, bottom: top + link.thickness });
    }
    return pts;
  });
  type Box = { x0: number; x1: number; y0: number; y1: number };
  const hit = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
  // A label may graze a flow band (the halo cuts it out cleanly), but it must
  // never sit on another node's bar, another label, or outside the chart: those
  // count as far worse than any number of band samples.
  const nodeBoxes = layout.nodes.map((n) => ({ id: n.id, box: { x0: n.x - 2, x1: n.x + n.width + 2, y0: n.y - 2, y1: n.y + Math.max(n.height, 2) + 2 } }));
  const placedBoxes: Box[] = [];
  const overlap = (box: Box, self: string) =>
    bandSamples.reduce((n, p) => n + (p.x > box.x0 && p.x < box.x1 && p.bottom > box.y0 && p.top < box.y1 ? 1 : 0), 0) +
    1000 * nodeBoxes.filter((n) => n.id !== self && hit(box, n.box)).length +
    1000 * placedBoxes.filter((b) => hit(box, b)).length +
    (box.x0 < 0 || box.y0 < 0 || box.x1 > layout.width || box.y1 > layout.height ? 1000 : 0);
  // lines: the label split for wrapping; the value always trails the last line.
  type Spot = { x: number; y: number; anchor: "start" | "end"; baseline: "middle" | "auto"; box: Box; lines: string[]; hits: number };
  const placeLabel = (node: (typeof layout.nodes)[number]): Spot => {
    // A long label ("Discarded (no application recorded)") has no one-line spot
    // that clears the next column's bars, so it wraps onto two lines instead of
    // running across a node.
    let spot = pickLabel(node, [node.label]);
    const cut = node.label.lastIndexOf(" ", Math.ceil(node.label.length / 2) + 4);
    if (spot.hits >= 1000 && cut > 0) {
      const wrapped = pickLabel(node, [node.label.slice(0, cut), node.label.slice(cut + 1)]);
      if (wrapped.hits < spot.hits) spot = wrapped;
    }
    placedBoxes.push(spot.box);
    return spot;
  };
  const pickLabel = (node: (typeof layout.nodes)[number], lines: string[]): Spot => {
    const value = String(node.value);
    const w = Math.max(...lines.map((l, i) => l.length + (i === lines.length - 1 ? 2 + value.length : 0))) * 6.2;
    const h = 13 * lines.length; // text block height
    const midY = node.y + node.height / 2;
    const bottom = node.y + Math.max(node.height, 2);
    const nx = node.x;
    const nr = node.x + node.width;
    const mk = (x: number, y: number, anchor: Spot["anchor"], baseline: Spot["baseline"], box: Box): Spot => ({ x, y, anchor, baseline, box, lines, hits: 0 });
    const right = mk(nr + 10, midY, "start", "middle", { x0: nr + 8, x1: nr + 12 + w, y0: midY - h / 2 - 2, y1: midY + h / 2 + 2 });
    const left = mk(nx - 10, midY, "end", "middle", { x0: nx - 12 - w, x1: nx - 8, y0: midY - h / 2 - 2, y1: midY + h / 2 + 2 });
    const aboveStart = mk(nx, node.y - 4, "start", "auto", { x0: nx, x1: nx + w, y0: node.y - 1 - h, y1: node.y - 1 });
    const aboveEnd = mk(nr, node.y - 4, "end", "auto", { x0: nr - w, x1: nr, y0: node.y - 1 - h, y1: node.y - 1 });
    const belowStart = mk(nx, bottom + 12, "start", "auto", { x0: nx, x1: nx + w, y0: bottom + 1, y1: bottom + 1 + h });
    const belowEnd = mk(nr, bottom + 12, "end", "auto", { x0: nr - w, x1: nr, y0: bottom + 1, y1: bottom + 1 + h });
    const hasOut = layout.links.some((l) => l.source === node.id);
    const hasIn = layout.links.some((l) => l.target === node.id);
    const order = !hasOut
      ? [right, aboveStart, aboveEnd, left, belowStart, belowEnd]
      : !hasIn
        ? [left, aboveEnd, aboveStart, right, belowEnd, belowStart]
        : [aboveStart, aboveEnd, right, left, belowStart, belowEnd];
    let best = order[0];
    let bestHits = Infinity;
    for (const spot of order) {
      const hits = overlap(spot.box, node.id);
      if (hits === 0) return spot;
      if (hits < bestHits) [best, bestHits] = [spot, hits];
    }
    return { ...best, hits: bestHits };
  };
  // The halo matches the card behind the chart (bg-surface/50 over --bg), so
  // where a label does graze a band it reads as a clean cut-out, not an outline.
  const halo = "color-mix(in srgb, var(--surface) 50%, var(--bg))";

  return (
    <section id="pipeline-sankey" className="scroll-hint-scope @container mt-10 scroll-mt-8" aria-labelledby="sankey-heading">
      <h2 id="sankey-heading" className="text-xs font-semibold uppercase tracking-[0.2em] text-muted">
        Pipeline Sankey
      </h2>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        Current tracker snapshot. Status-log transitions keep interview-then-reject
        on the interview path — a later Rejected does not erase the stage.
      </p>
      {/* Only when the card is narrower than the 720px chart (+ padding/border);
          fades out as the chart is scrolled to its end (scroll-hint, globals.css). */}
      <p aria-hidden="true" className="scroll-hint mt-3 hidden text-xs text-faint @max-[745px]:block">Scroll →</p>

      {/* The card frame stays put; the inner scroller carries the right-edge fade
          (scroll-fade-x), so the fade never eats the card's border. */}
      <div className="mt-4 overflow-hidden rounded-xl border border-border bg-surface/50 @max-[745px]:mt-1.5">
        <div className="scroll-fade-x scroll-hint-source overflow-x-auto p-3">
        <svg
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          className="h-auto w-full min-w-[720px]"
          role="img"
          aria-labelledby="sankey-title sankey-desc"
        >
          <title id="sankey-title">Application pipeline Sankey</title>
          <desc id="sankey-desc">
            {graph.total} tracked roles flowing from tracked through submitted to waiting,
            company-engaged, and terminal outcomes.
          </desc>

          {layout.links.map((link) => {
            const tone = toneById.get(link.source) ?? "neutral";
            const sourceLabel = labelById.get(link.source) ?? link.source;
            const targetLabel = labelById.get(link.target) ?? link.target;
            return (
              <g key={`${link.source}-${link.target}`}>
                <title>{`${link.value} roles: ${sourceLabel} → ${targetLabel}`}</title>
                <path d={link.d} className={cn(TONE_LINK[tone] ?? TONE_LINK.neutral, "outline-none")} />
              </g>
            );
          })}

          {layout.nodes.map((node) => {
            const label = placeLabel(node);
            return (
              <g key={node.id}>
                <title>{`${node.label}: ${node.value}`}</title>
                <rect
                  x={node.x}
                  y={node.y}
                  width={node.width}
                  height={Math.max(node.height, 2)}
                  rx={3}
                  className={TONE_NODE[node.tone] ?? TONE_NODE.neutral}
                />
                <text
                  x={label.x}
                  y={label.y}
                  textAnchor={label.anchor}
                  dominantBaseline={label.baseline}
                  className="fill-foreground text-[11px] font-medium"
                  stroke={halo}
                  strokeWidth={3}
                  strokeLinejoin="round"
                  paintOrder="stroke"
                >
                  {label.lines.map((line, i) => (
                    <tspan
                      key={i}
                      x={label.x}
                      // Two lines: centre the pair on a middle baseline; above a
                      // node the last line keeps the anchor's baseline.
                      dy={i > 0 ? "1.2em" : label.lines.length === 1 ? undefined : label.baseline === "middle" ? "-0.6em" : label.y < node.y ? "-1.2em" : undefined}
                    >
                      {line}
                      {i === label.lines.length - 1 && (
                        <tspan className="fill-muted font-normal" stroke={halo} strokeWidth={3} paintOrder="stroke">
                          {`  ${node.value}`}
                        </tspan>
                      )}
                    </tspan>
                  ))}
                </text>
              </g>
            );
          })}
        </svg>
        </div>
      </div>

      <div className="sr-only">
        <table>
          <caption>Pipeline Sankey flows</caption>
          <thead>
            <tr>
              <th>From</th>
              <th>To</th>
              <th>Roles</th>
            </tr>
          </thead>
          <tbody>
            {graph.links.map((link) => (
              <tr key={`${link.source}-${link.target}`}>
                <td>{labelById.get(link.source) ?? link.source}</td>
                <td>{labelById.get(link.target) ?? link.target}</td>
                <td>{link.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
