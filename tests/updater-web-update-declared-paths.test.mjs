#!/usr/bin/env node
/**
 * updater-web-update-declared-paths.test.mjs — the opt-in web/ update (#3269)
 * and the paths an install declares as its own in config/local-paths.txt.
 *
 * web/'s install and build output stays with the old tree and is deleted with
 * it, and an ignored file where the target ships one is replaced. A declared
 * path is user-owned (DATA_CONTRACT.md "The Rule"), so the update defers
 * instead: first the matching rule on its own, then `apply --include-web
 * --confirm` end to end on the fixture updater-web-update-apply.test.mjs uses
 * (tests/helpers/web-update-fixture.mjs).
 */
import { rmSync, existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail } from './helpers.mjs';
import { ROOT, fixtureBase, createUpstreamFixture } from './helpers/web-update-fixture.mjs';

const fb = fixtureBase('co-web-declared-');
const { base, read, tail } = fb;

console.log('\n🧪 web/ update: paths declared in config/local-paths.txt are never deleted or replaced');

try {
  const { userOwnedAmong } = await import(pathToFileURL(join(ROOT, 'lib', 'update-web.mjs')).href);
  const dir = join(base, 'rule');
  mkdirSync(join(dir, 'web', '.next', 'mine'), { recursive: true });
  writeFileSync(join(dir, 'web', '.next', 'notes.txt'), 'mine\n');
  const same = (p) => p;
  const among = (userPaths, entries, fold = same) => JSON.stringify(userOwnedAmong(dir, userPaths, entries, fold));
  const entries = ['web/.next/', 'web/node_modules/', 'web/next-env.d.ts', 'web/.env'];
  const cases = [
    // A file inside build output: named when it is there, not when it is not.
    [['web/.next/notes.txt'], '["web/.next/notes.txt"]'],
    [['web/.next/gone.txt'], '[]'],
    // A directory prefix inside it, and one that covers the entry or all of web/.
    [['web/.next/mine/'], '["web/.next/mine/"]'],
    [['web/.next/'], '["web/.next/"]'],
    [['web/'], JSON.stringify([...entries].sort())],
    // An exact path is one path: it claims no neighbour that shares its start.
    [['web/.env'], '["web/.env"]'],
    [['web/.envelope', 'web/next-env.d.ts.bak', 'cv.md', 'web/src/app/page.tsx'], '[]'],
  ];
  const wrong = cases.filter(([userPaths, want]) => among(userPaths, entries) !== want).map(([userPaths]) => `${userPaths} -> ${among(userPaths, entries)}`);
  const folded = among(['web/.NEXT/notes.txt'], entries, (p) => p.toLowerCase());
  if (wrong.length === 0 && folded === '["web/.NEXT/notes.txt"]' && among(['web/.NEXT/'], entries) === '[]') {
    pass('a declared path is matched like the user layer: an exact path or a directory prefix, inside or over an entry, folded only where the filesystem folds');
  } else fail(`declared paths matched wrongly: ${JSON.stringify(wrong)} folded ${folded}`);

  const fx = createUpstreamFixture(fb);
  const { inst, installedWeb, releaseWeb, cli, webAt, diskIs, reset } = fx;
  const declaration = join(inst, 'config', 'local-paths.txt');
  const notes = join(inst, 'web', '.next', 'notes.txt');
  {
    reset();
    writeFileSync(notes, 'my own notes, kept in build output\n');
    mkdirSync(join(inst, 'config'), { recursive: true });
    writeFileSync(declaration, '# mine\nweb/.next/notes.txt\n');
    const deferred = cli(['apply', '--include-web', '--confirm']);
    const kept = existsSync(notes) && read(notes) === 'my own notes, kept in build output\n';
    if (deferred.status === 4 && /declared as yours are where the update would delete or replace them/.test(deferred.stderr)
      && /Paths declared as yours \(config\/local-paths\.txt\)[^\n]*\n\s+web\/\.next\/notes\.txt/.test(deferred.stderr)
      && kept && webAt() === installedWeb && diskIs(installedWeb)) {
      pass('a declared file inside web/.next: apply --include-web defers (exit 4), lists it, and leaves the file and web/ as they were');
    } else fail(`declared file in build output: exit ${deferred.status}, kept ${kept} ${tail(deferred)}`);

    // Moved out, the same command goes through.
    rmSync(notes, { force: true });
    const applied = cli(['apply', '--include-web', '--confirm']);
    if (applied.status === 0 && webAt() === releaseWeb && diskIs(releaseWeb)) pass('once the declared file is moved out, the same command updates web/');
    else fail(`after moving the declared file: exit ${applied.status} ${tail(applied)}`);
    rmSync(declaration, { force: true });
  }
} catch (err) {
  fail(`web/ update declared-paths test crashed: ${err.stack || err.message}`);
}

rmSync(base, { recursive: true, force: true, maxRetries: 3 });
