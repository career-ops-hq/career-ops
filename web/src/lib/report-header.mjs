const FIELD_KEYS = {
  date: "Date",
  fecha: "Date",
  url: "URL",
  "apply url": "Apply URL",
  archetype: "Archetype",
  arquetipo: "Archetype",
  score: "Score",
  legitimacy: "Legitimacy",
  legitimidad: "Legitimacy",
  pdf: "PDF",
  "evaluation scope": "Evaluation scope",
};

const DECISION_LABELS = {
  decision: "Decision",
  القرار: "Decision",
  beslutning: "Decision",
  entscheidung: "Decision",
  decisión: "Decision",
  décision: "Decision",
  निर्णय: "Decision",
  keputusan: "Decision",
  decisione: "Decision",
  決定: "Decision",
  결정: "Decision",
  beslissing: "Decision",
  decyzja: "Decision",
  decisão: "Decision",
  решение: "Decision",
  karar: "Decision",
  рішення: "Decision",
  "quyết định": "Decision",
  决定: "Decision",
};

function fieldName(raw) {
  const key = raw.trim().toLowerCase();
  if (Object.hasOwn(DECISION_LABELS, key)) return DECISION_LABELS[key];
  if (Object.hasOwn(FIELD_KEYS, key)) return FIELD_KEYS[key];
  return undefined;
}

function normalizeNewlines(text) {
  return String(text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function readReport(md) {
  const normalized = normalizeNewlines(md);
  const lines = normalized.split("\n");
  let cut = lines.findIndex((l, i) => i > 0 && (/^\s*-{3,}\s*$/.test(l) || /^##\s/.test(l)));
  if (cut === -1) {
    // No section break. Keep a leading title and **Field:** lines as the
    // header, and leave the rest of the file in the body. A hard stop at
    // line 10 dropped the opening of a report that has neither rule.
    cut = 0;
    while (cut < lines.length) {
      const line = lines[cut];
      if (line.trim() === "" || /^#\s+/.test(line) || /^\s*\*\*.+?:\*\*/.test(line)) {
        cut += 1;
        continue;
      }
      break;
    }
  }

  const headerLines = lines.slice(0, cut);
  let bodyStart = cut;
  if (/^\s*-{3,}\s*$/.test(lines[cut] ?? "")) bodyStart = cut + 1;
  const body = lines.slice(bodyStart).join("\n").trim();

  let title = null;
  let legitimacy = null;
  const fields = [];

  for (const l of headerLines) {
    const h = l.match(/^#\s+(.+)/);
    if (h) {
      title = h[1].replace(/^Evaluat?i[oó]n:?\s*/i, "").trim();
      continue;
    }
    const m = l.match(/^\s*\*\*(.+?):\*\*\s*(.*)$/);
    if (!m) continue;
    const label = fieldName(m[1]);
    const value = m[2].trim();
    if (!label || !value) continue;
    if (label === "Legitimacy") legitimacy = value;
    fields.push({ label, value });
  }

  return { title, fields, legitimacy, body: body || normalized };
}
