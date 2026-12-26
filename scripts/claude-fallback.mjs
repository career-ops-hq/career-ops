#!/usr/bin/env node
// Usage: node scripts/claude-fallback.mjs <claude-binary> [claude args...]
import { runClaudeWithFallback } from '../lib/claude-fallback.mjs';

const [bin, ...args] = process.argv.slice(2);
if (!bin) {
  process.stderr.write('usage: claude-fallback.mjs <claude-binary> [args...]\n');
  process.exit(2);
}
process.exitCode = await runClaudeWithFallback(bin, args);
