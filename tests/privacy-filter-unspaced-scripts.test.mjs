// The contact redaction finds the candidate's name in text that puts no space around it. The name
// used to end only where no letter follows, so in Chinese, Japanese, Korean and Thai it was found
// on a line of its own and went out to the hosted model from every sentence.
// Run: node --test tests/privacy-filter-unspaced-scripts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NODE, ROOT } from './helpers.mjs';
import { PLACEHOLDERS, redactCandidatePII, restoreCandidatePII } from '../utils/privacy-filter.mjs';

const profile = (name) => `candidate:\n  full_name: ${JSON.stringify(name)}\nprivacy:\n  redact_contact_info: true\n`;
const redact = (name, text) => redactCandidatePII(text, profile(name));
const P = PLACEHOLDERS.name;

test('a name is found inside a sentence', () => {
  for (const [name, text, expected] of [
    ['王小明', '我是王小明。王小明负责支付系统', `我是${P}。${P}负责支付系统`],
    ['王小明', '王小明2020年入职', `${P}2020年入职`],
    ['山田太郎', '山田太郎と申します', `${P}と申します`],
    ['김민준', '안녕하세요, 김민준입니다. 김민준은 개발자', `안녕하세요, ${P}입니다. ${P}은 개발자`],
    ['김민준'.normalize('NFD'), '김민준은', `${P}은`],
    ['สมชาย ใจดี', 'ผมชื่อสมชาย ใจดีครับ', `ผมชื่อ${P}ครับ`],
    // A Latin name in such a sentence.
    ['Jane Doe', '我叫Jane Doe，저는 Jane Doe입니다', `我叫${P}，저는 ${P}입니다`],
  ]) {
    assert.equal(redact(name, text), expected, text);
    assert.equal(restoreCandidatePII(expected, profile(name)), text.replaceAll(name.normalize('NFC'), name), text);
  }
});

test('a name of two characters is found', () => {
  for (const text of ['# 王芳', '姓名：王芳', '我是王芳，']) assert.equal(redact('王芳', text), text.replace('王芳', P), text);
  assert.equal(redact('이산', '이산입니다'), `${P}입니다`);
  // Two Latin letters are part of too many other things.
  assert.equal(redact('Bo', 'Bo, BO'), 'Bo, BO');
  assert.equal(redact('王', '王芳'), '王芳');
});

test('a name is found with and without a space between its parts', () => {
  for (const name of ['山田太郎', '山田 太郎', '山田\u3000太郎']) {
    for (const text of ['山田太郎', '山田 太郎', '山田\u3000太郎', '山\u200b田太郎']) assert.equal(redact(name, `氏名：${text}です`), `氏名：${P}です`, `${name}, ${text}`);
  }
  // Two characters are often spaced to the width of three.
  assert.equal(redact('王芳', '王\u3000芳'), P);
  assert.equal(redact('Jane Doe', 'JaneDoe'), 'JaneDoe');
});

test('another word or syllable stays as it is', () => {
  for (const [name, text] of [
    ['Jane Doe', 'Jane Doerr, Mary-Jane Doe2, xJane Doe'],
    // A final consonant belongs to the syllable, and a voicing mark to its kana.
    ['김미나', '김미난'], ['たなか', 'たなが'], ['たなか', 'たなが'.normalize('NFD')],
    ['王小明', '王小红'],
  ]) assert.equal(redact(name, text), text, `${name}: ${text}`);
});

test('a long run of blanks or of one character stays linear', () => {
  for (const text of ['王'.repeat(200000), `王${' '.repeat(200000)}`.repeat(2), '王 '.repeat(100000)]) {
    const start = performance.now();
    assert.equal(redact('王小明', text), text);
    assert.ok(performance.now() - start < 2000, text.slice(0, 4));
  }
});

test('openai-tailor sends no name to the endpoint and puts it back into the CV', async () => {
  const name = '王芳';
  const dir = mkdtempSync(join(tmpdir(), 'co-privacy-cjk-'));
  const page = `<!DOCTYPE html>\n<html><body><h1>${P}</h1><p>${P}负责支付系统</p></body></html>`;
  let sent = '';
  const server = createServer((req, res) => {
    req.setEncoding('utf8').on('data', (chunk) => { sent += chunk; }).on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: page }, finish_reason: 'stop' }] }));
    });
  });
  try {
    for (const sub of ['config', 'modes', 'templates', 'output']) mkdirSync(join(dir, sub));
    writeFileSync(join(dir, 'config', 'profile.yml'), profile(name));
    writeFileSync(join(dir, 'cv.md'), `# ${name}\n\n${name}负责支付系统。\n`);
    writeFileSync(join(dir, 'jd.txt'), '招聘后端工程师，负责支付系统。\n');
    writeFileSync(join(dir, 'report.md'), `# 评估\n\n${name}的经验符合要求。\n`);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const env = { ...process.env, CAREER_OPS_ROOT: dir };
    delete env.CAREER_OPS_DATA_DIR;
    const child = spawn(NODE, [join(ROOT, 'openai-tailor.mjs'), '--url', `http://127.0.0.1:${server.address().port}/v1`, '--model', 'm',
      '--jd', join(dir, 'jd.txt'), '--report', join(dir, 'report.md')], { cwd: dir, env });
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { out += chunk; });
    const [status] = await once(child, 'close');
    assert.equal(status, 0, out);
    assert.match(sent, /负责支付系统/);
    assert.ok(!sent.includes(name), 'the name was sent');
    const [html] = readdirSync(join(dir, 'output')).filter((file) => file.endsWith('.html'));
    assert.equal(readFileSync(join(dir, 'output', html), 'utf8').trim(), page.replaceAll(P, name));
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
