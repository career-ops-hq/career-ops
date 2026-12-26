/**
 * @typedef {{ kind: "scalar", value: string }
 *   | { kind: "chips", items: string[] }
 *   | { kind: "table", columns: string[], rows: ConfigNode[][] }
 *   | { kind: "list", items: ConfigNode[] }
 *   | { kind: "fields", fields: { key: string, node: ConfigNode }[] }
 *   | { kind: "empty" }} ConfigNode
 */

function isPlainObject(value) {
  return value !== null && typeof value === "object"
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function display(value) {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** @param {unknown} value @returns {ConfigNode} */
export function configNode(value) {
  if (Array.isArray(value)) {
    if (!value.length) return { kind: "empty" };
    if (value.every((item) => item === null || typeof item !== "object" || item instanceof Date)) {
      return { kind: "chips", items: value.map(display) };
    }
    if (value.every(isPlainObject)) {
      const columns = [...new Set(value.flatMap((item) => Object.keys(item)))];
      if (columns.length <= 8) {
        return {
          kind: "table", columns,
          rows: value.map((item) => columns.map((key) =>
            Object.hasOwn(item, key) ? configNode(item[key]) : { kind: "empty" },
          )),
        };
      }
    }
    return { kind: "list", items: value.map(configNode) };
  }
  if (isPlainObject(value)) {
    const fields = Object.entries(value).map(([key, item]) => ({ key, node: configNode(item) }));
    return fields.length ? { kind: "fields", fields } : { kind: "empty" };
  }
  return { kind: "scalar", value: display(value) };
}
