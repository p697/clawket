#!/usr/bin/env node
// Checks that the committed Wrangler configurations name nobody's account, zone, team or host.
// It reads the raw text, comments included, and lets through only what is known to be a placeholder.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIG = /(?:^|\/)wrangler[^/]*\.(?:toml|jsonc?)$/;
/** The files that hold the real values. Git ignores them unless somebody forces it. */
const LOCAL = /\.local\.(?:toml|jsonc?)$/;

/** Account, zone and namespace ids: 32 hex digits, or a database id in its usual groups. */
const ID = /\b(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/gi;
/** An Apple team or key id. */
const TEAM = /\b(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z0-9]{10}\b/g;
/** Anything with a dot inside: a host, an app id, a file, a number. */
const DOTTED = /[a-z0-9_-]+(?:\.[a-z0-9_-]+)+/gi;
const PLACEHOLDER = [
  /^(?:[a-z0-9-]+\.)*example\.(?:com|net|org)$/i,
  /^(?:TEAMID\.)?com\.example\.[a-z0-9.]+$/i,
  /^127\.0\.0\.1$/,
  /^\d+\.\d+$/,
  /\.(?:[cm]?[jt]s|jsonc?|toml|md)$/i,
];
/** `[durable_objects.bindings]` has a dot as well. */
const TABLE = /^\s*\[{1,2}[\w.]+\]{1,2}\s*$/gm;

/** The relay of the 4.0 clients: its log may hold counted words only (docs/rules/link.md). */
const QUIET = 'apps/link-worker/';
const QUIET_SETTINGS = [
  ['invocation logs are not off', /^\[observability\.logs\][^[]*^invocation_logs = false$/m],
  ['traces are not off', /^\[observability\.traces\][^[]*^enabled = false$/m],
  ['query strings are not left out of the log', /^\[observability\][^[]*^redact_query_string = true$/m],
  ['workers.dev is not off, so there is a second host', /^workers_dev = false$/m],
];

/** Checks `files` ({ path, text } of every Wrangler configuration git knows). */
export function checkWranglerExamples(files) {
  const failures = [];
  let ids = 0;
  let names = 0;
  for (const { path: file, text } of files) {
    if (LOCAL.test(file)) failures.push(`${file}: holds real values and must stay out of git`);
    if (!/^\s*"?name"?\s*[=:]\s*"[^"]+"/m.test(text)) failures.push(`${file}: is no Wrangler configuration`);
    const at = (index) => `${file}:${text.slice(0, index).split('\n').length}`;
    for (const { 0: id, index } of text.matchAll(ID)) {
      ids += 1;
      if (/[^0-]/.test(id)) failures.push(`${at(index)}: a real id; write zeros`);
    }
    for (const { index } of text.matchAll(TEAM)) failures.push(`${at(index)}: looks like an Apple team or key id; write TEAMID`);
    // Spaces instead of the table names, so that the line numbers stay right.
    const values = text.replace(TABLE, (table) => table.replace(/\S/g, ' '));
    for (const { 0: name, index } of values.matchAll(DOTTED)) {
      names += 1;
      if (!PLACEHOLDER.some((known) => known.test(name))) failures.push(`${at(index)}: a real name; use a host under example.com`);
    }
    if (file.startsWith(QUIET)) {
      for (const [failure, setting] of QUIET_SETTINGS) if (!setting.test(text)) failures.push(`${file}: ${failure}`);
    }
  }
  if (!files.some(({ path: file }) => file.startsWith(QUIET))) failures.push(`${QUIET}: no configuration was found`);
  if (ids === 0 || names === 0) failures.push('no ids or no names were found');
  return { failures, files: files.length, ids, names };
}

function readRepository(root) {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  return [...new Set(listed.split('\0'))]
    .filter((file) => CONFIG.test(file) && existsSync(path.join(root, file)))
    .map((file) => ({ path: file, text: readFileSync(path.join(root, file), 'utf8') }));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = checkWranglerExamples(readRepository(REPOSITORY_ROOT));
  console.log(`wrangler configurations: checked ${result.files} files with ${result.ids} ids and ${result.names} names`);
  if (result.failures.length) {
    // The value itself stays out of the message, because the CI log is public.
    for (const failure of result.failures) console.error(`  ${failure}`);
    console.error(`wrangler configurations failed: ${result.failures.length} problems`);
    process.exitCode = 1;
  }
}
