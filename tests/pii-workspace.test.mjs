// tests/pii-workspace.test.mjs — tests for pii-workspace tokenization tool.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  scrub,
  rehydrate,
  loadTokenMap,
  saveTokenMap,
  replaceUserFile,
  isTokenKey,
} from '../pii-workspace.mjs';

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pii-ws-test-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('scrub allocates YAML-safe tokens and reuses only on exact case match', () => {
  const mockGuard = {
    textValues: new Set(['jordan placeholder', 'project nightingale']),
  };
  const map = {};

  const text = 'Candidate Jordan Placeholder worked on Project Nightingale. Another Jordan Placeholder.';
  const scrubbed = scrub(text, mockGuard, map);

  assert.match(scrubbed, /PRIVACY_VALUE_1/);
  assert.match(scrubbed, /PRIVACY_VALUE_2/);
  // Unquoted scalar validity: no braces, colons, or quotes
  assert.doesNotMatch(scrubbed, /[{}[\]:"]/);

  // Exact spelling match reuses token (jordan placeholder is processed second due to length)
  assert.equal(scrubbed.match(/PRIVACY_VALUE_2/g).length, 2);

  // Case difference allocates separate token
  const differentCase = 'Small jordan placeholder was here.';
  const scrubbedDiff = scrub(differentCase, mockGuard, map);
  assert.match(scrubbedDiff, /PRIVACY_VALUE_3/);
  assert.equal(map['PRIVACY_VALUE_3'], 'jordan placeholder');
});

test('scrub processes guard.textValues longest first using sorted copy without mutating guard', () => {
  const originalOrder = ['jordan', 'jordan placeholder'];
  const mockGuard = {
    textValues: new Set(originalOrder),
  };
  const map = {};
  const text = 'Candidate Jordan Placeholder arrived today.';
  const scrubbed = scrub(text, mockGuard, map);

  // Entire phrase 'Jordan Placeholder' should be tokenized as one token, not 'PRIVACY_VALUE_1 Placeholder'
  assert.equal(scrubbed, 'Candidate PRIVACY_VALUE_1 arrived today.');
  assert.equal(map['PRIVACY_VALUE_1'], 'Jordan Placeholder');
  // Original Set iteration order preserved
  assert.deepEqual([...mockGuard.textValues], originalOrder);
});

test('scrub never matches a configured value inside a token, new or existing', () => {
  const mockGuard = { textValues: new Set(['Jane Smith', 'value']) };

  // A new token must not be scrubbed again by a shorter value that it contains.
  const map = {};
  const scrubbed = scrub('Contact: Jane Smith', mockGuard, map);
  assert.equal(scrubbed, 'Contact: PRIVACY_VALUE_1');
  assert.deepEqual(map, { PRIVACY_VALUE_1: 'Jane Smith' });
  assert.equal(rehydrate(scrubbed, map), 'Contact: Jane Smith');

  // A file scrubbed before keeps its tokens intact on a second scrub.
  const rescrubbed = scrub('PRIVACY_VALUE_1 wrote it; Jane Smith signed it.', mockGuard, map);
  assert.equal(rescrubbed, 'PRIVACY_VALUE_1 wrote it; PRIVACY_VALUE_1 signed it.');
  assert.deepEqual(map, { PRIVACY_VALUE_1: 'Jane Smith' });

  // Legacy tokens from the map are kept too.
  const legacyMap = { __NAME__: 'Jane Smith' };
  assert.equal(scrub('__NAME__ (Jane Smith)', { textValues: new Set(['Jane Smith', '__NAME']) }, legacyMap), '__NAME__ (__NAME__)');
});

test('scrub handles numeric-only guard without throwing', () => {
  const mockGuard = {
    textValues: new Set(),
    digitStrings: new Set(['150000']),
    digitRuns: new Set(['150000']),
  };
  const map = {};
  const text = 'Base salary: 150000';
  const scrubbed = scrub(text, mockGuard, map);
  assert.equal(scrubbed, 'Base salary: 150000');
  assert.equal(Object.keys(map).length, 0);
});

test('scrub resumes searching after start of rejected overlapping match to scrub later occurrence', () => {
  const mockGuard = {
    textValues: new Set(['professor anna', 'anna anna']),
  };
  const map = {};
  const text = 'Professor Anna Anna Anna';
  const scrubbed = scrub(text, mockGuard, map);

  // 'Professor Anna' is scrubbed as PRIVACY_VALUE_1.
  // The first 'Anna Anna' overlaps with 'Professor Anna' and is rejected.
  // Resuming after start finds the later non-overlapping 'Anna Anna'.
  assert.equal(scrubbed, 'PRIVACY_VALUE_1 PRIVACY_VALUE_2');
  assert.equal(map['PRIVACY_VALUE_1'], 'Professor Anna');
  assert.equal(map['PRIVACY_VALUE_2'], 'Anna Anna');

  // Verify rehydration restores the original text
  const restored = rehydrate(scrubbed, map);
  assert.equal(restored, text);
});

test('scrub matches against original text so placeholder tokens are never processed as input', () => {
  // If guard has 'value' (>= 5 chars) which matches inside 'PRIVACY_VALUE_1'
  const mockGuard = {
    textValues: new Set(['jane doe', 'value']),
  };
  const map = {};
  const text = 'Jane Doe';
  const scrubbed = scrub(text, mockGuard, map);
  assert.equal(scrubbed, 'PRIVACY_VALUE_1');
  assert.equal(map['PRIVACY_VALUE_1'], 'Jane Doe');
  assert.equal(map['PRIVACY_VALUE_2'], undefined);
});

test('rehydrate performs single-pass lookup avoiding prefix corruption for overlapping tokens', () => {
  const map = {
    PRIVACY_VALUE_1: 'Alice',
    PRIVACY_VALUE_10: 'Bob',
    PRIVACY_VALUE_100: 'Charlie',
  };

  // Text contains PRIVACY_VALUE_10 and PRIVACY_VALUE_100
  const input = 'First: PRIVACY_VALUE_1, Tenth: PRIVACY_VALUE_10, Hundredth: PRIVACY_VALUE_100.';
  const restored = rehydrate(input, map);

  assert.equal(restored, 'First: Alice, Tenth: Bob, Hundredth: Charlie.');
  // Must not produce corrupted forms like "Alice0"
  assert.doesNotMatch(restored, /Alice0/);
});

test('rehydrate handles legacy tokens in descending length order', () => {
  const map = {
    SHORT: 'short_val',
    SHORT_EXTRA: 'long_val',
  };

  const input = 'Tokens: SHORT_EXTRA and SHORT.';
  const restored = rehydrate(input, map);

  assert.equal(restored, 'Tokens: long_val and short_val.');
  assert.doesNotMatch(restored, /short_val_EXTRA/);
});

test('rehydrate matches numeric and legacy tokens in a single pass without re-processing inserted values', () => {
  const map = {
    TOKEN_A: 'value with TOKEN_B inside',
    TOKEN_B: 'replaced_val',
    PRIVACY_VALUE_1: 'value with PRIVACY_VALUE_2 inside',
    PRIVACY_VALUE_2: 'another_val',
  };

  const input = 'Test: TOKEN_A and PRIVACY_VALUE_1.';
  const restored = rehydrate(input, map);

  assert.equal(restored, 'Test: value with TOKEN_B inside and value with PRIVACY_VALUE_2 inside.');
  assert.doesNotMatch(restored, /replaced_val/);
  assert.doesNotMatch(restored, /another_val/);
});

test('replaceUserFile writes atomically and preserves file mode', () => {
  withTempDir((dir) => {
    const target = path.join(dir, 'test.txt');
    fs.writeFileSync(target, 'initial', { mode: 0o644 });
    const expectedMode = fs.statSync(target).mode & 0o777;

    replaceUserFile(target, 'updated');
    assert.equal(fs.readFileSync(target, 'utf8'), 'updated');

    // On non-Windows platforms verify mode preservation
    if (process.platform !== 'win32') {
      const mode = fs.statSync(target).mode & 0o777;
      assert.equal(mode, expectedMode);
    }
  });
});

test('replaceUserFile preserves restrictive mode (0o600) set via chmodSync', () => {
  withTempDir((dir) => {
    const target = path.join(dir, 'restrictive.txt');
    fs.writeFileSync(target, 'initial');
    try {
      fs.chmodSync(target, 0o600);
    } catch {
      /* ignore on platforms where chmod is not supported */
    }

    replaceUserFile(target, 'updated');
    assert.equal(fs.readFileSync(target, 'utf8'), 'updated');

    if (process.platform !== 'win32') {
      const mode = fs.statSync(target).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  });
});

test('replaceUserFile cleans up temporary file on successful write', () => {
  withTempDir((dir) => {
    const target = path.join(dir, 'test.txt');
    replaceUserFile(target, 'hello');
    assert.equal(fs.readFileSync(target, 'utf8'), 'hello');
    const tempFiles = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(`.${path.basename(target)}.`) && f.endsWith('.tmp'));
    assert.equal(tempFiles.length, 0, 'no temporary files left after success');
  });
});

test('replaceUserFile cleans up temporary file if write fails', () => {
  withTempDir((dir) => {
    // Pointing target to an existing directory forces write/rename to fail (EISDIR / EPERM)
    const target = path.join(dir, 'dir_as_target');
    fs.mkdirSync(target);

    assert.throws(() => replaceUserFile(target, 'hello'));
    const tempFiles = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(`.${path.basename(target)}.`) && f.endsWith('.tmp'));
    assert.equal(tempFiles.length, 0, 'no temporary files left after failed write');
  });
});

test('replaceUserFile preserves symlink target and updates destination', (t) => {
  withTempDir((dir) => {
    const realTarget = path.join(dir, 'real.txt');
    const symlinkTarget = path.join(dir, 'symlink.txt');
    fs.writeFileSync(realTarget, 'original content', 'utf8');
    try {
      fs.symlinkSync(realTarget, symlinkTarget);
    } catch {
      t.skip('symlinks not supported on this platform/privilege level');
      return;
    }

    replaceUserFile(symlinkTarget, 'updated content');
    assert.equal(fs.readFileSync(realTarget, 'utf8'), 'updated content');
    assert.equal(fs.lstatSync(symlinkTarget).isSymbolicLink(), true);
  });
});

test('saveTokenMap cleans up temporary file on successful write', () => {
  withTempDir((dir) => {
    const target = path.join(dir, 'test.json');
    saveTokenMap({ test: 'hello' }, target);
    assert.deepEqual(loadTokenMap(target), { test: 'hello' });
    const tempFiles = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(`.${path.basename(target)}.`) && f.endsWith('.tmp'));
    assert.equal(tempFiles.length, 0, 'no temporary files left after success');
  });
});

test('saveTokenMap cleans up temporary file if write fails', () => {
  withTempDir((dir) => {
    // Pointing target to an existing directory forces write/rename to fail (EISDIR / EPERM)
    const target = path.join(dir, 'dir_as_target');
    fs.mkdirSync(target);

    assert.throws(() => saveTokenMap({ test: 'hello' }, target));
    const tempFiles = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(`.${path.basename(target)}.`) && f.endsWith('.tmp'));
    assert.equal(tempFiles.length, 0, 'no temporary files left after failed write');
  });
});

test('loadTokenMap throws error on corrupt or invalid token map file', () => {
  withTempDir((dir) => {
    const corruptFile = path.join(dir, 'corrupt-map.json');
    fs.writeFileSync(corruptFile, 'not valid json {', 'utf8');
    assert.throws(() => loadTokenMap(corruptFile), /Error reading token map/);

    const arrayFile = path.join(dir, 'array-map.json');
    fs.writeFileSync(arrayFile, '["an", "array"]', 'utf8');
    assert.throws(() => loadTokenMap(arrayFile), /invalid token map structure/);

    const absentFile = path.join(dir, 'absent-map.json');
    assert.deepEqual(loadTokenMap(absentFile), {});
  });
});

test('pii-workspace.mjs --help and -h print usage and exit 0', () => {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  for (const flag of ['--help', '-h']) {
    const res = spawnSync(process.execPath, [path.join(root, 'pii-workspace.mjs'), flag], {
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /^Usage: node pii-workspace\.mjs <scrub\|restore\|status>/);
  }
});

test('restore removes token map when completed with none unresolved and keeps it if unresolved remain', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const cvFile = path.join(dir, 'cv.md');

    // Case 1: All tokens resolved -> token map removed
    fs.writeFileSync(tokenMap, JSON.stringify({ PRIVACY_VALUE_1: 'Alice' }), 'utf8');
    fs.writeFileSync(cvFile, 'Candidate: PRIVACY_VALUE_1', 'utf8');

    const resClean = spawnSync(process.execPath, [scriptPath, 'restore'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(resClean.status, 0);
    assert.equal(fs.readFileSync(cvFile, 'utf8'), 'Candidate: Alice');
    assert.equal(fs.existsSync(tokenMap), false, 'token map should be removed after clean restore');

    // Case 2: Unresolved tokens remain -> token map kept
    fs.writeFileSync(tokenMap, JSON.stringify({ PRIVACY_VALUE_1: 'Alice' }), 'utf8');
    fs.writeFileSync(cvFile, 'Candidate: PRIVACY_VALUE_1 and PRIVACY_VALUE_99', 'utf8');

    const resUnresolved = spawnSync(process.execPath, [scriptPath, 'restore'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(resUnresolved.status, 0);
    assert.equal(fs.readFileSync(cvFile, 'utf8'), 'Candidate: Alice and PRIVACY_VALUE_99');
    assert.equal(fs.existsSync(tokenMap), true, 'token map should be preserved when tokens remain unresolved');
  });
});

test('restore retains token map when entries remain unaccounted for in restored files', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const cvFile = path.join(dir, 'cv.md');

    // Token map has 2 entries, but cv.md only has PRIVACY_VALUE_1 and other user files are absent
    fs.writeFileSync(
      tokenMap,
      JSON.stringify({ PRIVACY_VALUE_1: 'Alice', PRIVACY_VALUE_2: 'SecretCompany' }),
      'utf8'
    );
    fs.writeFileSync(cvFile, 'Candidate: PRIVACY_VALUE_1', 'utf8');

    const res = spawnSync(process.execPath, [scriptPath, 'restore'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(res.status, 0);
    assert.equal(fs.readFileSync(cvFile, 'utf8'), 'Candidate: Alice');
    assert.equal(fs.existsSync(tokenMap), true, 'token map must be kept when map entries remain unaccounted for');
    assert.match(res.stderr + res.stdout, /1 token map entry\(ies\) not restored; retaining/);
  });
});

test('restore reports deletion failure and sets nonzero exit code when token map cannot be unlinked', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const cvFile = path.join(dir, 'cv.md');

    fs.writeFileSync(tokenMap, JSON.stringify({ PRIVACY_VALUE_1: 'Alice' }), 'utf8');
    fs.writeFileSync(cvFile, 'Candidate: PRIVACY_VALUE_1', 'utf8');

    const scriptUrl = pathToFileURL(scriptPath).href;
    const preload = `
      import fs from 'node:fs';
      const orig = fs.unlinkSync;
      fs.unlinkSync = (p) => {
        if (typeof p === 'string' && p.includes('.pii-token-map.json')) {
          const err = new Error('simulated permission denied');
          err.code = 'EPERM';
          throw err;
        }
        return orig(p);
      };
      process.argv = [process.argv[0], ${JSON.stringify(scriptPath)}, 'restore'];
      await import(${JSON.stringify(scriptUrl)});
    `;

    const res = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', preload],
      {
        encoding: 'utf8',
        env: { ...process.env, CAREER_OPS_ROOT: dir },
      }
    );

    assert.equal(res.status, 1, 'process must exit nonzero on deletion failure');
    assert.match(res.stderr + res.stdout, /Error removing token map at/);
    assert.equal(fs.readFileSync(cvFile, 'utf8'), 'Candidate: Alice', 'file should still be restored');
    assert.equal(fs.existsSync(tokenMap), true, 'token map remains on disk after failed unlink');
  });
});

test('restore retains token map when a tokenized file is absent even if all keys were restored from another file', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const cvFile = path.join(dir, 'cv.md');

    // Token map recorded cv.md and config/profile.yml as tokenized; both shared PRIVACY_VALUE_1
    fs.writeFileSync(
      tokenMap,
      JSON.stringify({
        __files__: ['cv.md', 'config/profile.yml'],
        PRIVACY_VALUE_1: 'Alice',
      }),
      'utf8'
    );
    // cv.md is present and contains PRIVACY_VALUE_1; config/profile.yml is absent
    fs.writeFileSync(cvFile, 'Candidate: PRIVACY_VALUE_1', 'utf8');

    const res = spawnSync(process.execPath, [scriptPath, 'restore'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(res.status, 0);
    assert.equal(fs.readFileSync(cvFile, 'utf8'), 'Candidate: Alice');
    assert.equal(fs.existsSync(tokenMap), true, 'token map must be kept when a tokenized file is absent');
    assert.match(res.stderr + res.stdout, /tokenized file\(s\) absent \(config\/profile\.yml\); retaining/);
  });
});

test('scrub records tokenized files and restore removes map when all tokenized files are restored', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const configDir = path.join(dir, 'config');
    fs.mkdirSync(configDir, { recursive: true });

    // Provide config/privacy.yml
    fs.writeFileSync(
      path.join(configDir, 'privacy.yml'),
      'protected:\n  names:\n    - Jane Doe\n',
      'utf8'
    );
    const cvFile = path.join(dir, 'cv.md');
    fs.writeFileSync(cvFile, 'Candidate: Jane Doe', 'utf8');

    const privacyPath = path.join(configDir, 'privacy.yml');

    // Run scrub
    const resScrub = spawnSync(process.execPath, [scriptPath, 'scrub'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_PRIVACY: privacyPath },
    });
    assert.equal(resScrub.status, 0);
    assert.equal(fs.existsSync(tokenMap), true);
    const savedMap = JSON.parse(fs.readFileSync(tokenMap, 'utf8'));
    assert.deepEqual(savedMap.__files__, ['cv.md']);

    // Run restore
    const resRestore = spawnSync(process.execPath, [scriptPath, 'restore'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_PRIVACY: privacyPath },
    });
    assert.equal(resRestore.status, 0);
    assert.equal(fs.readFileSync(cvFile, 'utf8'), 'Candidate: Jane Doe');
    assert.equal(fs.existsSync(tokenMap), false, 'token map should be unlinked after all tokenized files restored');
  });
});

test('isTokenKey distinguishes metadata __files__ and __restored__ from tokens including double-underscore tokens', () => {
  assert.equal(isTokenKey('__files__'), false);
  assert.equal(isTokenKey('__restored__'), false);
  assert.equal(isTokenKey('__NAME__'), true);
  assert.equal(isTokenKey('__EMAIL__'), true);
  assert.equal(isTokenKey('PRIVACY_VALUE_1'), true);
  assert.equal(isTokenKey('TOKEN_A'), true);
});

test('rehydrate and restore preserve and restore legacy double-underscore tokens like __NAME__ while treating __files__ as metadata', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const cvFile = path.join(dir, 'cv.md');

    // Token map contains legacy __NAME__ token and __files__ metadata
    fs.writeFileSync(
      tokenMap,
      JSON.stringify({
        __files__: ['cv.md'],
        __NAME__: 'Alice Smith',
        PRIVACY_VALUE_1: 'Acme Corp',
      }),
      'utf8'
    );
    fs.writeFileSync(cvFile, 'Candidate: __NAME__ at PRIVACY_VALUE_1', 'utf8');

    const res = spawnSync(process.execPath, [scriptPath, 'restore'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(res.status, 0);
    assert.equal(fs.readFileSync(cvFile, 'utf8'), 'Candidate: Alice Smith at Acme Corp');
    assert.equal(fs.existsSync(tokenMap), false, 'token map should be unlinked after all tokens including __NAME__ are restored');
  });
});

test('restore retains token map when legacy double-underscore token like __NAME__ is unrestored', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const cvFile = path.join(dir, 'cv.md');

    fs.writeFileSync(
      tokenMap,
      JSON.stringify({
        __files__: ['cv.md'],
        __NAME__: 'Alice Smith',
      }),
      'utf8'
    );
    fs.writeFileSync(cvFile, 'Candidate: Someone Else', 'utf8');

    const res = spawnSync(process.execPath, [scriptPath, 'restore'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(res.status, 0);
    assert.equal(fs.existsSync(tokenMap), true, 'token map must be kept when __NAME__ is not restored');
    assert.match(res.stderr + res.stdout, /1 token map entry\(ies\) not restored; retaining/);
  });
});

test('restore preserves completed progress across retries when a later file write fails', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const cvFile = path.join(dir, 'cv.md');
    const profileDir = path.join(dir, 'config');
    fs.mkdirSync(profileDir, { recursive: true });
    const profileFile = path.join(profileDir, 'profile.yml');

    fs.writeFileSync(cvFile, 'Candidate: PRIVACY_VALUE_1', 'utf8');
    fs.writeFileSync(profileFile, 'name: PRIVACY_VALUE_2', 'utf8');

    fs.writeFileSync(
      tokenMap,
      JSON.stringify({
        __files__: ['cv.md', 'config/profile.yml'],
        PRIVACY_VALUE_1: 'Alice Smith',
        PRIVACY_VALUE_2: 'Secret Name',
      }),
      'utf8'
    );

    // Targeted EACCES injection in child process for writes to profile.yml
    const scriptUrl = pathToFileURL(scriptPath).href;
    const preload = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const origAccess = fs.accessSync;
      fs.accessSync = function accessSync(p, ...args) {
        if (typeof p === 'string' && p.includes('profile.yml')) {
          const err = new Error('EACCES: permission denied');
          err.code = 'EACCES';
          throw err;
        }
        return origAccess.call(this, p, ...args);
      };
      syncBuiltinESMExports();
      process.argv = [process.argv[0], ${JSON.stringify(scriptPath)}, 'restore'];
      await import(${JSON.stringify(scriptUrl)});
    `;

    const resFail = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', preload],
      {
        encoding: 'utf8',
        env: { ...process.env, CAREER_OPS_ROOT: dir },
      }
    );

    // First attempt failed on profile.yml
    assert.equal(resFail.status, 1);
    // cv.md was already restored
    assert.equal(fs.readFileSync(cvFile, 'utf8'), 'Candidate: Alice Smith');
    // Token map is preserved with both mappings retained
    assert.equal(fs.existsSync(tokenMap), true);
    const midMap = JSON.parse(fs.readFileSync(tokenMap, 'utf8'));
    assert.equal(midMap.PRIVACY_VALUE_1, 'Alice Smith');
    assert.equal(midMap.PRIVACY_VALUE_2, 'Secret Name');

    // Second attempt (retry) without the failure hook
    const resRetry = spawnSync(process.execPath, [scriptPath, 'restore'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });

    assert.equal(resRetry.status, 0);
    assert.equal(fs.readFileSync(profileFile, 'utf8'), 'name: Secret Name');
    // Token map is cleanly removed after retry finishes restoring remaining file
    assert.equal(fs.existsSync(tokenMap), false);
  });
});

test('scrub removes re-scrubbed tokens from map.__restored__ before saving map', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const cvFile = path.join(dir, 'cv.md');
    const configDir = path.join(dir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    const privacyPath = path.join(configDir, 'privacy.yml');

    fs.writeFileSync(
      privacyPath,
      'protected:\n  names:\n    - Jane Doe\n',
      'utf8'
    );
    // cv.md has real value
    fs.writeFileSync(cvFile, 'Candidate: Jane Doe', 'utf8');

    // Token map claims PRIVACY_VALUE_1 was restored
    fs.writeFileSync(
      tokenMap,
      JSON.stringify({
        __files__: ['cv.md'],
        __restored__: ['PRIVACY_VALUE_1', 'OTHER_TOKEN'],
        PRIVACY_VALUE_1: 'Jane Doe',
      }),
      'utf8'
    );

    // Run scrub
    const resScrub = spawnSync(process.execPath, [scriptPath, 'scrub'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_PRIVACY: privacyPath },
    });
    assert.equal(resScrub.status, 0);

    const savedMap = JSON.parse(fs.readFileSync(tokenMap, 'utf8'));
    // PRIVACY_VALUE_1 was written back into cv.md, so it must be removed from __restored__
    assert.deepEqual(savedMap.__restored__, ['OTHER_TOKEN']);
  });
});

test('scrub reserves IDs already used by markers in text so new tokens do not collide', () => {
  const mockGuard = { textValues: new Set(['Jane Smith']) };
  const map = {};
  // text already contains unmapped marker PRIVACY_VALUE_1
  const text = 'Existing note: PRIVACY_VALUE_1; Candidate: Jane Smith';
  const scrubbed = scrub(text, mockGuard, map);

  // Jane Smith must NOT receive PRIVACY_VALUE_1; it must receive PRIVACY_VALUE_2
  assert.equal(scrubbed, 'Existing note: PRIVACY_VALUE_1; Candidate: PRIVACY_VALUE_2');
  assert.equal(map['PRIVACY_VALUE_1'], undefined);
  assert.equal(map['PRIVACY_VALUE_2'], 'Jane Smith');

  // On restore, unmapped PRIVACY_VALUE_1 is preserved as-is
  const restored = rehydrate(scrubbed, map);
  assert.equal(restored, text);
});

test('scrubbing PRIVACY_VALUE_10 does not invalidate progress for PRIVACY_VALUE_1 in map.__restored__', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const cvFile = path.join(dir, 'cv.md');
    const configDir = path.join(dir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    const privacyPath = path.join(configDir, 'privacy.yml');

    fs.writeFileSync(
      privacyPath,
      'protected:\n  names:\n    - Target Company\n',
      'utf8'
    );
    fs.writeFileSync(cvFile, 'Works at: Target Company', 'utf8');

    // Token map already has 9 tokens, so next token allocated is PRIVACY_VALUE_10
    const existingTokens = {};
    for (let i = 1; i <= 9; i++) {
      existingTokens[`PRIVACY_VALUE_${i}`] = `Value_${i}`;
    }

    fs.writeFileSync(
      tokenMap,
      JSON.stringify({
        __files__: ['cv.md'],
        __restored__: ['PRIVACY_VALUE_1'],
        ...existingTokens,
      }),
      'utf8'
    );

    const resScrub = spawnSync(process.execPath, [scriptPath, 'scrub'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_PRIVACY: privacyPath },
    });
    assert.equal(resScrub.status, 0);

    const savedMap = JSON.parse(fs.readFileSync(tokenMap, 'utf8'));
    // Target Company received PRIVACY_VALUE_10
    assert.equal(savedMap['PRIVACY_VALUE_10'], 'Target Company');
    // PRIVACY_VALUE_1 must remain in __restored__
    assert.deepEqual(savedMap.__restored__, ['PRIVACY_VALUE_1']);
  });
});

test('status detects legacy tokens in map present in user files', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const cvFile = path.join(dir, 'cv.md');

    // Token map contains legacy token __NAME__
    fs.writeFileSync(
      tokenMap,
      JSON.stringify({
        __NAME__: 'Alice Smith',
      }),
      'utf8'
    );
    fs.writeFileSync(cvFile, 'Candidate: __NAME__', 'utf8');

    const res = spawnSync(process.execPath, [scriptPath, 'status'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /cv\.md: contains tokens/);
  });
});

test('scrub throws RangeError when allocating a token index that is not a safe integer', () => {
  withTempDir((dir) => {
    const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
    const tokenMap = path.join(dir, '.pii-token-map.json');
    const cvFile = path.join(dir, 'cv.md');
    const configDir = path.join(dir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    const privacyPath = path.join(configDir, 'privacy.yml');

    fs.writeFileSync(
      privacyPath,
      'protected:\n  names:\n    - Alice Smith\n',
      'utf8'
    );
    // Token map already holds MAX_SAFE_INTEGER so next index cannot be safely incremented
    fs.writeFileSync(
      tokenMap,
      JSON.stringify({
        [`PRIVACY_VALUE_${Number.MAX_SAFE_INTEGER}`]: 'Existing Value',
      }),
      'utf8'
    );
    fs.writeFileSync(cvFile, 'Candidate: Alice Smith', 'utf8');

    const res = spawnSync(process.execPath, [scriptPath, 'scrub'], {
      encoding: 'utf8',
      env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Cannot allocate token ID.*exceeds Number\.MAX_SAFE_INTEGER/);
  });
});





// #8317: every profile file, the user's own files, and a token map outside the data root.
function runCli(dir, mode, extraEnv = {}) {
  const scriptPath = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pii-workspace.mjs');
  return spawnSync(process.execPath, [scriptPath, mode], {
    encoding: 'utf8',
    env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_PRIVACY: path.join(dir, 'config', 'privacy.yml'), PII_TOKEN_MAP: '', ...extraEnv },
  });
}

function writeFiles(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text, 'utf8');
  }
}

test('scrub and restore cover article-digest.md and data/career-profile.yml', () => {
  withTempDir((dir) => {
    writeFiles(dir, {
      'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\n',
      'article-digest.md': 'Built at Jane Placeholder Labs.\n',
      'data/career-profile.yml': 'name: Jane Placeholder\n',
    });
    assert.equal(runCli(dir, 'scrub').status, 0);
    for (const f of ['article-digest.md', 'data/career-profile.yml']) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      assert.doesNotMatch(text, /Jane Placeholder/, `${f} still holds the value`);
      assert.match(text, /PRIVACY_VALUE_1/);
    }
    assert.equal(runCli(dir, 'restore').status, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'data/career-profile.yml'), 'utf8'), 'name: Jane Placeholder\n');
    assert.equal(fs.existsSync(path.join(dir, '.pii-token-map.json')), false);
  });
});

test('scrub and restore cover modes/_brief.md, which triage reads in place of cv.md', () => {
  withTempDir((dir) => {
    const brief = '# Jane Placeholder — Triage Brief\n\n## Identity\nSenior engineer.\n';
    writeFiles(dir, {
      'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\n',
      'modes/_brief.md': brief,
    });
    const scrubbed = runCli(dir, 'scrub');
    assert.equal(scrubbed.status, 0, scrubbed.stderr);
    const text = fs.readFileSync(path.join(dir, 'modes/_brief.md'), 'utf8');
    assert.doesNotMatch(text, /Jane Placeholder/, 'modes/_brief.md still holds the value');
    assert.match(text, /^# PRIVACY_VALUE_1 — Triage Brief/);
    assert.equal(runCli(dir, 'restore').status, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'modes/_brief.md'), 'utf8'), brief);
    assert.equal(fs.existsSync(path.join(dir, '.pii-token-map.json')), false);
  });
});

test('workspace_files adds the user\'s own files and skips paths outside the data root or the map', () => {
  withTempDir((dir) => {
    writeFiles(dir, {
      'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\nworkspace_files:\n  - notes/me.md\n  - ../outside.md\n  - /etc/hostname\n  - .pii-token-map.json\n',
      'notes/me.md': 'Jane Placeholder\n',
      'cv.md': 'Jane Placeholder\n',
    });
    const res = runCli(dir, 'scrub');
    assert.equal(res.status, 0, res.stderr);
    assert.match(fs.readFileSync(path.join(dir, 'notes/me.md'), 'utf8'), /^PRIVACY_VALUE_1/);
    for (const bad of ['../outside.md', '/etc/hostname', '.pii-token-map.json']) {
      assert.ok(res.stderr.includes(`"${bad}" is not a file inside the data root`), `no warning for ${bad}`);
    }
    const map = JSON.parse(fs.readFileSync(path.join(dir, '.pii-token-map.json'), 'utf8'));
    assert.deepEqual([...map.__files__].sort(), ['cv.md', 'notes/me.md']);
  });
});

test('restore puts back a tokenized file even after it is dropped from workspace_files', () => {
  withTempDir((dir) => {
    writeFiles(dir, {
      'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\nworkspace_files:\n  - notes/me.md\n',
      'notes/me.md': 'Jane Placeholder\n',
    });
    assert.equal(runCli(dir, 'scrub').status, 0);
    fs.writeFileSync(path.join(dir, 'config/privacy.yml'), 'protected:\n  names:\n    - Jane Placeholder\n', 'utf8');
    assert.equal(runCli(dir, 'restore').status, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'notes/me.md'), 'utf8'), 'Jane Placeholder\n');
  });
});

test('restore keeps the token map while a tokenized file is skipped, and finishes once its path is corrected', (t) => {
  withTempDir((dir) => {
    withTempDir((outside) => {
      const mapFile = path.join(dir, '.pii-token-map.json');
      const notes = path.join(dir, 'notes');
      const moved = path.join(outside, 'notes');
      const read = (file) => fs.readFileSync(file, 'utf8');
      writeFiles(dir, {
        'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\nworkspace_files:\n  - notes/me.md\n',
        'cv.md': 'Jane Placeholder\n',
        'notes/me.md': 'Jane Placeholder\n',
      });
      assert.equal(runCli(dir, 'scrub').status, 0);
      fs.cpSync(notes, moved, { recursive: true });
      fs.rmSync(notes, { recursive: true });
      try {
        // A junction needs no special rights on Windows; other systems ignore the type.
        fs.symlinkSync(moved, notes, 'junction');
      } catch {
        t.skip('links are not available here');
        return;
      }

      // The second restore has nothing left to put back, and still keeps the map.
      for (const run of ['first', 'second']) {
        const res = runCli(dir, 'restore');
        assert.equal(res.status, 0, res.stderr);
        assert.match(res.stderr, /1 tokenized file\(s\) skipped \(notes\/me\.md\); retaining the token map/, run);
        assert.ok(res.stderr.includes(mapFile), 'the message says where the map is');
        assert.equal(read(path.join(dir, 'cv.md')), 'Jane Placeholder\n');
        assert.equal(read(path.join(moved, 'me.md')), 'PRIVACY_VALUE_1\n');
        assert.deepEqual(JSON.parse(read(mapFile)).__files__, ['notes/me.md'], run);
      }

      // A scrub in between reuses the map and keeps the skipped file on its list.
      assert.equal(runCli(dir, 'scrub').status, 0);
      const map = JSON.parse(read(mapFile));
      assert.equal(map.PRIVACY_VALUE_1, 'Jane Placeholder');
      assert.deepEqual([...map.__files__].sort(), ['cv.md', 'notes/me.md']);

      fs.unlinkSync(notes);
      fs.cpSync(moved, notes, { recursive: true });
      assert.equal(runCli(dir, 'restore').status, 0);
      assert.equal(read(path.join(notes, 'me.md')), 'Jane Placeholder\n');
      assert.equal(read(path.join(dir, 'cv.md')), 'Jane Placeholder\n');
      assert.equal(fs.existsSync(mapFile), false);
    });
  });
});

test('restore keeps the token map for a listed file outside the data root, not for another spelling of a restored one', () => {
  withTempDir((parent) => {
    const dir = path.join(parent, 'data');
    const mapFile = path.join(dir, '.pii-token-map.json');
    const cases = [
      ['../other.md', true],
      ['../other.md', true, { PRIVACY_VALUE_2: 'Example Street' }], // a value no restored file holds
      ['./cv.md', false],
    ];
    for (const [entry, kept, more] of cases) {
      writeFiles(dir, {
        '.pii-token-map.json': JSON.stringify({ __files__: ['cv.md', entry], PRIVACY_VALUE_1: 'Jane Placeholder', ...more }),
        'cv.md': 'PRIVACY_VALUE_1\n',
        '../other.md': 'PRIVACY_VALUE_1\n',
      });
      const res = runCli(dir, 'restore');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(fs.readFileSync(path.join(dir, 'cv.md'), 'utf8'), 'Jane Placeholder\n');
      assert.equal(fs.readFileSync(path.join(parent, 'other.md'), 'utf8'), 'PRIVACY_VALUE_1\n');
      assert.equal(fs.existsSync(mapFile), kept, entry);
      assert.equal(res.stderr.includes(`skipped (${entry}); retaining the token map at ${mapFile}`), kept, res.stderr);
    }
  });
});

// Notepad's "UTF-16" and `>` in Windows PowerShell 5 write FF FE and little-endian text.
const utf16 = (text) => Buffer.from(`\uFEFF${text}`, 'utf16le');
const PRIVACY_YML = 'protected:\n  names:\n    - Jane Placeholder\n';

test('restore keeps the token map while a file is saved as UTF-16, and finishes once it is UTF-8 again', () => {
  withTempDir((dir) => {
    const mapFile = path.join(dir, '.pii-token-map.json');
    const cv = path.join(dir, 'cv.md');
    const profile = path.join(dir, 'config', 'profile.yml');
    writeFiles(dir, { 'config/privacy.yml': PRIVACY_YML, 'cv.md': '# Jane Placeholder\n', 'config/profile.yml': 'name: Jane Placeholder\n' });
    assert.equal(runCli(dir, 'scrub').status, 0);
    const resaved = utf16(fs.readFileSync(cv, 'utf8'));
    fs.writeFileSync(cv, resaved);

    // The second restore has nothing left to put back, and still keeps the map.
    for (const run of ['first', 'second']) {
      const res = runCli(dir, 'restore');
      assert.equal(res.status, 0, res.stderr);
      assert.doesNotMatch(res.stdout, /cv\.md: real values restored/, run);
      assert.match(res.stderr, /cv\.md: not restored\. cv\.md is saved as UTF-16/, run);
      assert.ok(res.stderr.includes(`1 file(s) could not be read (cv.md); retaining the token map at ${mapFile}`), res.stderr);
      assert.equal(fs.readFileSync(profile, 'utf8'), 'name: Jane Placeholder\n', run);
      assert.deepEqual(fs.readFileSync(cv), resaved, run);
      const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
      assert.equal(map.PRIVACY_VALUE_1, 'Jane Placeholder', run);
      assert.deepEqual(map.__files__, ['cv.md'], run);
    }

    fs.writeFileSync(cv, '# PRIVACY_VALUE_1\n');
    assert.equal(runCli(dir, 'restore').status, 0);
    assert.equal(fs.readFileSync(cv, 'utf8'), '# Jane Placeholder\n');
    assert.equal(fs.existsSync(mapFile), false);
  });
});

test('restore keeps the token map for a UTF-16 file the map does not list', () => {
  withTempDir((dir) => {
    const mapFile = path.join(dir, '.pii-token-map.json');
    writeFiles(dir, {
      '.pii-token-map.json': JSON.stringify({ __files__: ['article-digest.md'], PRIVACY_VALUE_1: 'Jane Placeholder' }),
      'article-digest.md': 'PRIVACY_VALUE_1\n',
    });
    fs.writeFileSync(path.join(dir, 'cv.md'), utf16('# PRIVACY_VALUE_1\n'));
    const res = runCli(dir, 'restore');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.readFileSync(path.join(dir, 'article-digest.md'), 'utf8'), 'Jane Placeholder\n');
    assert.equal(JSON.parse(fs.readFileSync(mapFile, 'utf8')).PRIVACY_VALUE_1, 'Jane Placeholder');
  });
});

test('restore without a token map names a UTF-16 file and does not claim to keep a map', () => {
  withTempDir((dir) => {
    fs.writeFileSync(path.join(dir, 'cv.md'), utf16('# Jane Placeholder\n'));
    const res = runCli(dir, 'restore');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /cv\.md: not restored\. cv\.md is saved as UTF-16/);
    assert.doesNotMatch(res.stderr, /retaining/);
  });
});

test('restore still removes the map for UTF-8 files with a byte order mark, an accented first letter or no text', () => {
  withTempDir((dir) => {
    const files = { 'cv.md': '\uFEFF# Jane Placeholder\n', 'article-digest.md': '\u00c9cole, Jane Placeholder\n', 'modes/_brief.md': '' };
    writeFiles(dir, { 'config/privacy.yml': PRIVACY_YML, ...files });
    assert.equal(runCli(dir, 'scrub').status, 0);
    const res = runCli(dir, 'restore');
    assert.equal(res.status, 0, res.stderr);
    for (const [f, text] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), text, f);
    assert.equal(fs.existsSync(path.join(dir, '.pii-token-map.json')), false);
  });
});

test('scrub names a UTF-16 file as not scrubbed and goes on with the other files', () => {
  withTempDir((dir) => {
    const cv = path.join(dir, 'cv.md');
    writeFiles(dir, { 'config/privacy.yml': PRIVACY_YML, 'config/profile.yml': 'name: Jane Placeholder\n' });
    fs.writeFileSync(cv, utf16('# Jane Placeholder\n'));
    const res = runCli(dir, 'scrub');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /cv\.md: not scrubbed, any private value in it is still readable\. cv\.md is saved as UTF-16/);
    assert.doesNotMatch(res.stdout, /cv\.md/);
    assert.deepEqual(fs.readFileSync(cv), utf16('# Jane Placeholder\n'));
    assert.equal(fs.readFileSync(path.join(dir, 'config', 'profile.yml'), 'utf8'), 'name: PRIVACY_VALUE_1\n');
  });
});

test('status lists UTF-16 files as not checked instead of calling the data root clean', () => {
  withTempDir((dir) => {
    writeFiles(dir, { 'config/privacy.yml': PRIVACY_YML, 'reports/002-example.md': 'Nothing private.\n' });
    fs.writeFileSync(path.join(dir, 'cv.md'), utf16('# Jane Placeholder\n'));
    fs.writeFileSync(path.join(dir, 'reports', '001-example.md'), utf16('Jane Placeholder\n'));
    const res = runCli(dir, 'status');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /cv\.md: not checked \(saved as UTF-16\)/);
    assert.match(res.stdout, /may hold configured values \(2 file\(s\)\):\n  cv\.md\n  reports\/001-example\.md\n/);
    assert.match(res.stdout, /No configured text value was found in the text files that could be checked/);
    assert.doesNotMatch(res.stdout, /readable in any text file|no tokens detected/);

    writeFiles(dir, { 'cv.md': 'Nothing private.\n', 'reports/001-example.md': 'Nothing private.\n' });
    const clean = runCli(dir, 'status').stdout;
    assert.match(clean, /No configured text value is readable in any text file under the data root/);
    assert.doesNotMatch(clean, /[Nn]ot checked/);
  });
});

test('PII_TOKEN_MAP keeps the token map outside the data root', () => {
  withTempDir((dir) => {
    withTempDir((outside) => {
      const mapPath = path.join(outside, 'map.json');
      writeFiles(dir, {
        'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\n',
        'cv.md': 'Jane Placeholder\n',
      });
      assert.equal(runCli(dir, 'scrub', { PII_TOKEN_MAP: mapPath }).status, 0);
      assert.equal(fs.existsSync(path.join(dir, '.pii-token-map.json')), false);
      assert.equal(JSON.parse(fs.readFileSync(mapPath, 'utf8')).PRIVACY_VALUE_1, 'Jane Placeholder');
      const status = runCli(dir, 'status', { PII_TOKEN_MAP: mapPath });
      assert.doesNotMatch(status.stderr, /inside the data root/);
      assert.equal(runCli(dir, 'restore', { PII_TOKEN_MAP: mapPath }).status, 0);
      assert.equal(fs.readFileSync(path.join(dir, 'cv.md'), 'utf8'), 'Jane Placeholder\n');
      assert.equal(fs.existsSync(mapPath), false);
    });
  });
});

test('status warns about a map inside the data root and lists readable values without printing them', () => {
  withTempDir((dir) => {
    writeFiles(dir, {
      'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\n',
      'cv.md': 'Jane Placeholder\n',
      'reports/001-example.md': 'Candidate Jane Placeholder, Jane Placeholder.\n',
      'output/cv.pdf': 'Jane Placeholder',
      '.git/config': 'Jane Placeholder',
    });
    assert.equal(runCli(dir, 'scrub').status, 0);
    const res = runCli(dir, 'status');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /token map \(\.pii-token-map\.json\) is inside the data root/);
    assert.match(res.stdout, /reports\/001-example\.md: 2/);
    assert.doesNotMatch(res.stdout, /cv\.pdf|\.git/);
    assert.doesNotMatch(res.stdout, /^  config\/privacy\.yml:/m, 'the config holds the values by design and is not a file to fix');
    assert.match(res.stdout, /Not listed: config\/privacy\.yml holds the configured values by design/);
    assert.doesNotMatch(res.stdout + res.stderr, /Jane Placeholder/);
  });
});

test('workspace_files under protected: is refused, not guarded as values', async () => {
  const { readPrivacyConfig } = await import('../lib/privacy-guard.mjs');
  withTempDir((dir) => {
    const cfg = path.join(dir, 'privacy.yml');
    fs.writeFileSync(cfg, 'protected:\n  names:\n    - Jane Placeholder\n  workspace_files:\n    - notes/me.md\n', 'utf8');
    assert.throws(() => readPrivacyConfig(cfg), /workspace_files belongs at the top level/);
  });
});

test('a listed workspace file that does not exist is reported; a missing default is not', () => {
  withTempDir((dir) => {
    writeFiles(dir, {
      'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\nworkspace_files:\n  - notes/typo.md\n',
      'cv.md': 'Jane Placeholder\n',
    });
    const res = runCli(dir, 'scrub');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /workspace_files entry "notes\/typo\.md" does not exist; skipped/);
    assert.doesNotMatch(res.stderr, /article-digest\.md|_profile\.md/);
  });
});

test('a top-level workspace_files list is never read as protected values', async () => {
  const { readPrivacyConfig } = await import('../lib/privacy-guard.mjs');
  withTempDir((dir) => {
    const cfg = path.join(dir, 'privacy.yml');
    fs.writeFileSync(cfg, 'names:\n  - Jane Placeholder\nworkspace_files:\n  - notes/me.md\n', 'utf8');
    const config = readPrivacyConfig(cfg);
    assert.deepEqual(config.values, ['Jane Placeholder']);
    assert.deepEqual(config.workspaceFiles, ['notes/me.md']);
    fs.writeFileSync(cfg, 'protected:\n  names:\n    - Jane Placeholder\nworkspace_files: notes/me.md\n', 'utf8');
    assert.throws(() => readPrivacyConfig(cfg), /workspace_files must be a list/);
  });
});

test('restore never writes outside the data root for a path planted in the token map', () => {
  withTempDir((dir) => {
    writeFiles(dir, {
      '.pii-token-map.json': JSON.stringify({ __files__: ['cv.md', '../escaped.md'], PRIVACY_VALUE_1: 'Jane Placeholder' }),
      'cv.md': 'PRIVACY_VALUE_1\n',
    });
    const res = runCli(dir, 'restore');
    assert.match(res.stderr, /"\.\.\/escaped\.md" is not a file inside the data root/);
    assert.equal(fs.existsSync(path.join(dir, '..', 'escaped.md')), false);
    assert.equal(fs.readFileSync(path.join(dir, 'cv.md'), 'utf8'), 'Jane Placeholder\n');
  });
});

test('a listed path that leads outside the data root through a symbolic link is skipped', (t) => {
  withTempDir((dir) => {
    withTempDir((outside) => {
      fs.writeFileSync(path.join(outside, 'me.md'), 'Jane Placeholder\n', 'utf8');
      try {
        fs.symlinkSync(outside, path.join(dir, 'notes'), 'dir');
      } catch {
        t.skip('symbolic links are not available here');
        return;
      }
      writeFiles(dir, {
        'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\nworkspace_files:\n  - notes/me.md\n',
        'cv.md': 'Jane Placeholder\n',
      });
      const res = runCli(dir, 'scrub');
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /workspace_files entry "notes\/me\.md" leads outside the data root through a symbolic link; skipped/);
      assert.doesNotMatch(res.stderr, /does not exist/);
      assert.equal(fs.readFileSync(path.join(outside, 'me.md'), 'utf8'), 'Jane Placeholder\n');
      const map = JSON.parse(fs.readFileSync(path.join(dir, '.pii-token-map.json'), 'utf8'));
      assert.deepEqual(map.__files__, ['cv.md']);

      // A token map that names the same path does not lead restore there either.
      map.__files__.push('notes/me.md');
      fs.writeFileSync(path.join(dir, '.pii-token-map.json'), JSON.stringify(map), 'utf8');
      fs.writeFileSync(path.join(outside, 'me.md'), 'PRIVACY_VALUE_1\n', 'utf8');
      const restore = runCli(dir, 'restore');
      assert.match(restore.stderr, /token map __files__ entry "notes\/me\.md" leads outside the data root/);
      assert.equal(fs.readFileSync(path.join(outside, 'me.md'), 'utf8'), 'PRIVACY_VALUE_1\n');
    });
  });
});

// `bridge` links to a folder elsewhere, so bridge/.. is that folder's parent and
// not the data root. Windows drops the `..` as text when it opens a path.
const noDotDot = process.platform === 'win32' && 'Windows resolves .. as text when it opens a path';

test('a link that opens a file outside the data root is skipped, also when its text stays inside', { skip: noDotDot }, () => {
  withTempDir((dir) => {
    withTempDir((outside) => {
      writeFiles(outside, { 'inner/keep.md': '', 'me.md': 'Jane Placeholder\n' });
      writeFiles(dir, {
        'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\nworkspace_files:\n  - linked.md\n',
        'me.md': 'another file\n',
      });
      fs.symlinkSync(path.join(outside, 'inner'), path.join(dir, 'bridge'));
      fs.symlinkSync('bridge/../me.md', path.join(dir, 'linked.md'));
      const res = runCli(dir, 'scrub');
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stderr, /workspace_files entry "linked\.md" leads outside the data root through a symbolic link; skipped/);
      assert.equal(fs.readFileSync(path.join(outside, 'me.md'), 'utf8'), 'Jane Placeholder\n');
      assert.equal(fs.readFileSync(path.join(dir, 'me.md'), 'utf8'), 'another file\n');
    });
  });
});

test('a link that opens the token map is not scrubbed, also when its text names another file', { skip: noDotDot }, () => {
  withTempDir((dir) => {
    const map = { PRIVACY_VALUE_1: 'Jane Placeholder' };
    writeFiles(dir, {
      'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\nworkspace_files:\n  - linked.md\n',
      'vault/inner/keep.md': '',
      'vault/map.json': JSON.stringify(map),
      'map.json': 'another file\n',
    });
    fs.symlinkSync('vault/inner', path.join(dir, 'bridge'));
    fs.symlinkSync('bridge/../map.json', path.join(dir, 'linked.md'));
    const res = runCli(dir, 'scrub', { PII_TOKEN_MAP: path.join(dir, 'vault', 'map.json') });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /workspace_files entry "linked\.md" is the token map; skipped/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'vault', 'map.json'), 'utf8')), map);
    assert.equal(fs.readFileSync(path.join(dir, 'map.json'), 'utf8'), 'another file\n');
  });
});

test('status also counts lines that hold a configured number, without printing it', () => {
  withTempDir((dir) => {
    writeFiles(dir, {
      'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\n  phone: "+1 555 010 0199"\n',
      'notes/call.md': 'Call me on 555-010-0199.\nOr (555) 010 0199 after six.\n',
      'notes/dates.md': '2026-01-05\n55501\n00199\n',
    });
    const res = runCli(dir, 'status');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /notes\/call\.md: 2/);
    assert.doesNotMatch(res.stdout, /notes\/dates\.md/, 'digits on separate lines never join into a match');
    assert.doesNotMatch(res.stdout + res.stderr, /555|0199/);
  });
});

test('a listed folder whose name starts with two dots is inside the data root', () => {
  withTempDir((dir) => {
    writeFiles(dir, {
      'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\nworkspace_files:\n  - ..notes/me.md\n',
      '..notes/me.md': 'Jane Placeholder\n',
    });
    const res = runCli(dir, 'scrub');
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stderr, /\.\.notes/);
    assert.match(fs.readFileSync(path.join(dir, '..notes/me.md'), 'utf8'), /^PRIVACY_VALUE_1/);
    assert.equal(runCli(dir, 'restore').status, 0);
    assert.equal(fs.readFileSync(path.join(dir, '..notes/me.md'), 'utf8'), 'Jane Placeholder\n');
  });
});

test('a listed link to the token map is skipped, so the map is never scrubbed or restored as a file', (t) => {
  withTempDir((dir) => {
    writeFiles(dir, {
      'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\nworkspace_files:\n  - notes/map.md\n',
      'cv.md': 'Jane Placeholder\n',
    });
    assert.equal(runCli(dir, 'scrub').status, 0);
    const mapFile = path.join(dir, '.pii-token-map.json');
    const before = fs.readFileSync(mapFile, 'utf8');
    fs.mkdirSync(path.join(dir, 'notes'));
    try {
      fs.symlinkSync(mapFile, path.join(dir, 'notes', 'map.md'));
    } catch {
      t.skip('symbolic links are not available here');
      return;
    }
    const status = runCli(dir, 'status');
    assert.match(status.stderr, /workspace_files entry "notes\/map\.md" is the token map; skipped/);
    const res = runCli(dir, 'scrub');
    assert.match(res.stderr, /workspace_files entry "notes\/map\.md" is the token map; skipped/);
    const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    assert.equal(map.PRIVACY_VALUE_1, 'Jane Placeholder', 'the map keeps the real value');
    assert.deepEqual(map.__files__, JSON.parse(before).__files__);
  });
});

test('a default file that is a link to the token map is skipped, listed or not', (t) => {
  withTempDir((dir) => {
    writeFiles(dir, {
      'config/privacy.yml': 'protected:\n  names:\n    - Jane Placeholder\n',
      'config/profile.yml': 'name: Jane Placeholder\n',
    });
    assert.equal(runCli(dir, 'scrub').status, 0);
    const mapFile = path.join(dir, '.pii-token-map.json');
    try {
      fs.symlinkSync(mapFile, path.join(dir, 'cv.md'));
    } catch {
      t.skip('symbolic links are not available here');
      return;
    }
    const before = fs.readFileSync(mapFile, 'utf8');
    for (const config of [
      'protected:\n  names:\n    - Jane Placeholder\n',
      'protected:\n  names:\n    - Jane Placeholder\nworkspace_files:\n  - cv.md\n',
    ]) {
      fs.writeFileSync(path.join(dir, 'config/privacy.yml'), config, 'utf8');
      const res = runCli(dir, 'scrub');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.stderr.match(/"cv\.md" is the token map; skipped/g)?.length, 1, 'reported once');
      assert.doesNotMatch(res.stdout + res.stderr, /cv\.md: tokenized/);
      const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
      assert.equal(map.PRIVACY_VALUE_1, 'Jane Placeholder', 'the map keeps the real value');
      assert.deepEqual(map.__files__, JSON.parse(before).__files__);
    }
    const restore = runCli(dir, 'restore');
    assert.match(restore.stderr, /"cv\.md" is the token map; skipped/);
    assert.equal(fs.readFileSync(path.join(dir, 'config/profile.yml'), 'utf8'), 'name: Jane Placeholder\n');
  });
});

test('a value right before a digit gets a token that restores', () => {
  const guard = { textValues: new Set(['Jordan Placeholder']) };
  const map = {};
  const text = 'Jordan Placeholder and Jordan Placeholder0, Jordan Placeholder12, Jordan Placeholders';
  const scrubbed = scrub(text, guard, map);
  assert.equal(scrubbed, 'PRIVACY_VALUE_1 and PRIVACY_VALUE_2_0, PRIVACY_VALUE_2_12, PRIVACY_VALUE_1s');
  assert.deepEqual(map, { PRIVACY_VALUE_1: 'Jordan Placeholder', PRIVACY_VALUE_2_: 'Jordan Placeholder' });
  assert.equal(rehydrate(scrubbed, map), text);
  // Tokens allocated later must not turn the same text into another value.
  for (let i = 3; i <= 25; i++) map[`PRIVACY_VALUE_${i}`] = `Other ${i}`;
  assert.equal(rehydrate(scrubbed, map), text);
  // A second scrub leaves the tokens alone and allocates past them.
  assert.equal(scrub(scrubbed, guard, map), scrubbed);
  const unmapped = {};
  assert.equal(scrub('PRIVACY_VALUE_2_0 Jordan Placeholder', guard, unmapped), 'PRIVACY_VALUE_2_0 PRIVACY_VALUE_3');
});

test('a map key that ends in a number is not reused right before a digit', () => {
  const guard = { textValues: new Set(['Jordan Placeholder']) };
  const map = { CANDIDATE_1: 'Jordan Placeholder', CANDIDATE_17: 'Other Person' };
  const text = 'Jordan Placeholder7, Jordan Placeholder';
  const scrubbed = scrub(text, guard, map);
  assert.equal(scrubbed, 'PRIVACY_VALUE_1_7, CANDIDATE_1');
  assert.equal(rehydrate(scrubbed, map), text);
});

test('scrub then restore puts back a value before a digit and removes the map', () => {
  withTempDir((dir) => {
    const files = {
      'cv.md': 'Jordan Placeholder0\nJordan Placeholder\n',
      'config/privacy.yml': 'protected:\n  names:\n    - Jordan Placeholder\n',
    };
    writeFiles(dir, files);
    assert.equal(runCli(dir, 'scrub').status, 0);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'cv.md'), 'utf8'), /Jordan/);
    assert.match(runCli(dir, 'status').stdout, /cv\.md: contains tokens/);
    const res = runCli(dir, 'restore');
    assert.doesNotMatch(res.stderr, /unresolved|not restored/);
    assert.equal(fs.readFileSync(path.join(dir, 'cv.md'), 'utf8'), files['cv.md']);
    assert.equal(fs.existsSync(path.join(dir, '.pii-token-map.json')), false);
  });
});

test('scrubbing a value before a digit or a letter clears its token from map.__restored__', () => {
  withTempDir((dir) => {
    writeFiles(dir, {
      'cv.md': 'Jordan Placeholder7 and Jordan Placeholders\n',
      'config/privacy.yml': 'protected:\n  names:\n    - Jordan Placeholder\n',
      '.pii-token-map.json': JSON.stringify({
        __restored__: ['PRIVACY_VALUE_1', 'PRIVACY_VALUE_2_', 'OTHER_TOKEN'],
        PRIVACY_VALUE_1: 'Jordan Placeholder',
        PRIVACY_VALUE_2_: 'Jordan Placeholder',
      }),
    });
    assert.equal(runCli(dir, 'scrub').status, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'cv.md'), 'utf8'), 'PRIVACY_VALUE_2_7 and PRIVACY_VALUE_1s\n');
    const map = JSON.parse(fs.readFileSync(path.join(dir, '.pii-token-map.json'), 'utf8'));
    assert.deepEqual(map.__restored__, ['OTHER_TOKEN']);
  });
});
