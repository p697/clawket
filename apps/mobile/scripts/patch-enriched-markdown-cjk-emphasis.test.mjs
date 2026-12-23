import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyCharacter, isCjkOrIvs } from 'micromark-extension-cjk-friendly-util';
import {
  applyCjkEmphasisPatch,
  CJK_RANGES,
  COLLECT_ANCHOR,
  EMPHASIS_ANCHOR,
  MD4C_SOURCE,
  patchCjkEmphasis,
  STRIKE_ANCHOR,
} from './patch-enriched-markdown-cjk-emphasis.mjs';

const mobileRoot = fileURLToPath(new URL('..', import.meta.url));
const cases = JSON.parse(fs.readFileSync(new URL('../../../tests/markdown/emphasis-cases.json', import.meta.url), 'utf8'));
const upstream = `${COLLECT_ANCHOR}\n${EMPHASIS_ANCHOR} ==\n${STRIKE_ANCHOR}\n}`;

// Prints the spans the phone's parser reports, one document per NUL-ended input.
const HARNESS = `#include "md4c.c"
static int block(MD_BLOCKTYPE t, void* d, void* u) { (void)t; (void)d; (void)u; return 0; }
static void tag(MD_SPANTYPE t, const char* end) {
  const char* name = t == MD_SPAN_STRONG ? "strong" : t == MD_SPAN_EM ? "em" : t == MD_SPAN_DEL ? "del" : t == MD_SPAN_CODE ? "code" : 0;
  if(name) printf("<%s%s>", end, name);
}
static int enter(MD_SPANTYPE t, void* d, void* u) { (void)d; (void)u; tag(t, ""); return 0; }
static int leave(MD_SPANTYPE t, void* d, void* u) { (void)d; (void)u; tag(t, "/"); return 0; }
static int text(MD_TEXTTYPE t, const MD_CHAR* s, MD_SIZE n, void* u) { (void)t; (void)u; fwrite(s, 1, n, stdout); return 0; }
int main(void) {
  static char in[1 << 16];
  size_t size = fread(in, 1, sizeof in, stdin);
  /* The flags MD4CParser.cpp sets for chat text. */
  MD_PARSER parser = { 0, MD_FLAG_NOHTML | MD_FLAG_STRIKETHROUGH | MD_FLAG_TABLES | MD_FLAG_TASKLISTS | MD_FLAG_SPOILERS
    | MD_FLAG_PERMISSIVEAUTOLINKS, block, block, enter, leave, text, NULL, NULL };
  for(size_t at = 0; at < size; at += strlen(in + at) + 1) {
    if(md_parse(in + at, (MD_SIZE) strlen(in + at), &parser, NULL) != 0) return 1;
    putchar(0);
  }
  return 0;
}
`;

test('the installed phone parser renders the shared emphasis cases', () => {
  assert.ok(cases.length >= 30, 'the shared emphasis cases are missing');
  const source = path.join(mobileRoot, MD4C_SOURCE);
  const installed = fs.readFileSync(source, 'utf8');
  assert.equal(patchCjkEmphasis(installed), installed, 'the installed md4c source is not patched');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clawket-md4c-'));
  try {
    fs.writeFileSync(path.join(dir, 'harness.c'), HARNESS);
    execFileSync(process.env.CC || 'cc', ['-O1', '-I', path.dirname(source), '-o', path.join(dir, 'harness'), path.join(dir, 'harness.c')], { stdio: 'pipe' });
    const output = execFileSync(path.join(dir, 'harness'), { input: cases.map(([markdown]) => `${markdown}\0`).join('') });
    assert.deepEqual(output.toString().split('\0').slice(0, -1), cases.map(([, html]) => html));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('counts the same characters as Chinese, Japanese or Korean as desktop and web', () => {
  const ranges = [];
  let start = -1;
  for (let code = 0; code <= 0x110000; code++) {
    const cjk = code < 0x110000 && (code < 0xd800 || code > 0xdfff) && isCjkOrIvs(classifyCharacter(code));
    if (cjk && start < 0) start = code;
    if (!cjk && start >= 0) { ranges.push([start, code - 1]); start = -1; }
  }
  assert.deepEqual(CJK_RANGES, ranges);
});

test('patches the reviewed source once', () => {
  const patched = patchCjkEmphasis(upstream);
  assert.notEqual(patched, upstream);
  assert.equal(patchCjkEmphasis(patched), patched);
});

test('rejects empty, drifted, duplicate and half-patched sources', () => {
  const patched = patchCjkEmphasis(upstream);
  for (const source of [
    null, '', 'unknown upstream', upstream + STRIKE_ANCHOR, upstream.replace('left_level = 2', 'left_level = 3'),
    patched.replace('tmp - off == 2', 'tmp - off <= 2'), patched + EMPHASIS_ANCHOR, patched.replace('0x3001', '0x3000'),
  ]) assert.throws(() => patchCjkEmphasis(source));
});

test('patches standalone and hoisted installs, and writes nothing when any file mismatches', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawket-md4c-install-'));
  const mobile = path.join(root, 'apps/mobile');
  const files = [path.join(root, MD4C_SOURCE), path.join(mobile, MD4C_SOURCE)];
  try {
    assert.throws(() => applyCjkEmphasisPatch(mobile), /missing/);
    for (const file of files) fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(files[0], upstream);
    fs.writeFileSync(files[1], 'corrupted');
    assert.throws(() => applyCjkEmphasisPatch(mobile), /reviewed/);
    assert.equal(fs.readFileSync(files[0], 'utf8'), upstream);
    fs.writeFileSync(files[1], upstream);
    assert.equal(applyCjkEmphasisPatch(mobile), 2);
    for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), patchCjkEmphasis(upstream));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
