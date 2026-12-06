// tests/pipeline-op-contract.test.mjs — the job store POSTs pipeline-op kinds to
// /api/pipeline-op as `{ kind, ... }` while the route read only `body.op`, so
// every free op failed with "Unknown pipeline op: (none)". This puts the body
// the client really builds to the route's op resolver.
import { pass, fail, ROOT } from './helpers.mjs';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

console.log('\npipeline-op request contract');

if (!existsSync(join(ROOT, 'web', 'src'))) {
  pass('web/ absent, skipped');
} else {
  const { resolvePipelineOp } = await import(new URL('../web/src/lib/core/pipeline-op.mjs', import.meta.url).href);
  const store = readFileSync(join(ROOT, 'web/src/components/jobs/job-store.tsx'), 'utf8');
  const route = readFileSync(join(ROOT, 'web/src/app/api/pipeline-op/route.ts'), 'utf8');
  const kinds = [...store.match(/PIPELINE_OP_KINDS = new Set\(\[([^\]]*)\]/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const sent = store.match(/isPipelineOp \? "\/api\/pipeline-op"[\s\S]*?body: JSON\.stringify\(\{([^}]*)\}\)/);
  if (!sent || kinds.length === 0) fail('could not locate the client pipeline-op request in job-store.tsx');
  else {
    const keys = sent[1].split(',').map((s) => s.trim().split(':')[0].trim()).filter(Boolean);
    for (const kind of kinds) {
      const body = Object.fromEntries(keys.map((k) => [k, k === 'kind' ? kind : '']));
      if (resolvePipelineOp(body) === kind) pass(`client body for "${kind}" resolves to its op`);
      else fail(`client body for "${kind}" resolves to "${resolvePipelineOp(body)}"`);
    }
  }
  if (resolvePipelineOp({ op: 'refresh' }) === 'refresh') pass('legacy { op } body still resolves');
  else fail('legacy { op } body no longer resolves');
  if (route.includes('resolvePipelineOp(body)')) pass('route resolves the op through resolvePipelineOp');
  else fail('route does not use resolvePipelineOp');
}
