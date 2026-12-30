import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import "../helpers/web-ts-alias-loader.mjs";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

test("closing the tab stops the script the pipeline op started", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pipeline-op-cancel-"));
  const pidFile = path.join(root, "pid");
  fs.writeFileSync(
    path.join(root, "archive-posting.mjs"),
    `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => {}, 30_000);\n`,
  );
  const before = { root: process.env.CAREER_OPS_ROOT, code: process.env.CAREER_OPS_CODE_ROOT };
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = root;
  let pid = 0;
  t.after(() => {
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    for (const [key, value] of [["CAREER_OPS_ROOT", before.root], ["CAREER_OPS_CODE_ROOT", before.code]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const { POST } = await import("../../src/app/api/pipeline-op/route.ts");
  const res = await POST(new Request("http://localhost/api/pipeline-op", { method: "POST", body: JSON.stringify({ op: "archive" }) }));
  const reader = res.body.getReader();
  await reader.read();
  assert.ok(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8") !== ""), "the script started");
  pid = Number(fs.readFileSync(pidFile, "utf8"));

  await reader.cancel();

  assert.ok(await until(() => !alive(pid)), "the script is stopped");
});
