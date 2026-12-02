import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { normalizeAppearance } from "@/lib/appearance-schema.mjs";
import { readJsonFile } from "@/lib/json-file.mjs";

/**
 * The layout-affecting part of the saved appearance (page width and UI text
 * size), read on the server so the first paint already has it. Applying them
 * only after /api/appearance answered shifted every page sideways about a
 * second after load. A missing or damaged file renders the defaults; the
 * client store still reports a damaged file as before.
 */
export function readLayoutAppearance(): { width: "small" | "medium" | "full"; uiSize: number } {
  try {
    const raw = readJsonFile(path.join(careerOpsRoot(), "config", "ui-appearance.json"), undefined);
    const a = normalizeAppearance(raw);
    const width = a.width === "medium" || a.width === "full" ? a.width : "small";
    return { width, uiSize: a.uiSize };
  } catch {
    return { width: "small", uiSize: 100 };
  }
}
