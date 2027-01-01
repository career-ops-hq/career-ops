import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const edits = JSON.parse(fs.readFileSync(path.join(root, ".github/pally/10768e.json"), "utf8"));

for (const { file, old, new: replacement } of edits) {
  const target = path.join(root, file);
  const source = fs.readFileSync(target, "utf8");
  const first = source.indexOf(old);
  if (first === -1) throw new Error(`not found in ${file}: ${JSON.stringify(old.slice(0, 80))}`);
  if (source.indexOf(old, first + 1) !== -1) throw new Error(`multiple matches in ${file}: ${JSON.stringify(old.slice(0, 80))}`);
  fs.writeFileSync(target, source.slice(0, first) + replacement + source.slice(first + old.length));
  console.log(`edited ${file}`);
}
