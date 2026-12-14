import type fs from "node:fs";
import { atomicWrite0600 as atomicWrite0600Runtime } from "./clis-auth.mjs";

export type EnvWriteOps = {
  mkdirSync?: typeof fs.mkdirSync;
  writeFileSync?: typeof fs.writeFileSync;
  chmodSync?: typeof fs.chmodSync;
  renameSync?: typeof fs.renameSync;
  rmSync?: typeof fs.rmSync;
};

export function atomicWrite0600(file: string, content: string, ops: EnvWriteOps = {}): void {
  atomicWrite0600Runtime(file, content, ops);
}
