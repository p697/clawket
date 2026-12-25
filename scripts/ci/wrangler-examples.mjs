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

/** The relay of the 4.0 clients: nothing may store its requests (docs/rules/link.md). */
const RELAY = 'apps/link-worker/';
const RELAY_NEEDS = [
  ['workers_dev = false', 'there would be a second host'],
  ['observability.enabled = false', 'a stored log line holds the URL and the room'],
  ['observability.logs.enabled = false', 'a stored log line holds the URL and the room'],
  ['observability.logs.invocation_logs = false', 'an invocation log holds the URL and the address'],
  ['observability.redact_query_string = true', 'a log would hold query strings'],
  ['observability.traces.enabled = false', 'a trace holds the URL and the room'],
  ['analytics_engine_datasets.binding = "COUNTS"', 'the counters would have no place'],
  ['ratelimits.name = "UPGRADES"', 'nothing would limit new sockets'],
  ['durable_objects.bindings.name = "SIGNER"', 'no notification would be delivered'],
];
const RELAY_NEVER = [
  [/^(?:logpush = true|(?:streaming_)?tail_consumers\b|observability\.\w+\.destinations\b)/, 'sends requests to another place'],
  [/^env\./, 'would replace checked settings when that environment is deployed'],
];

/** Every `key = value` of a TOML text, with its table in front. A value over several lines gives its first one. */
function settingsOf(text) {
  let table = '';
  return text.split(/\r?\n/).flatMap((line) => {
    const [, name] = /^\s*\[{1,2}([\w.]+)\]{1,2}/.exec(line) ?? [];
    if (name) table = `${name}.`;
    const [, key, value] = /^\s*([\w.]+)\s*=\s*(.*?)\s*(?:#.*)?$/.exec(line) ?? [];
    return key ? [`${table}${key} = ${value}`] : [];
  });
}

/** Why the 4.0 relay may not run with this configuration, whether it is committed or a maintainer's own. */
export function relayProblems(text) {
  const settings = settingsOf(text);
  return [
    ...RELAY_NEEDS.filter(([setting]) => !settings.includes(setting)).map(([setting, why]) => `"${setting}" is missing: ${why}`),
    ...RELAY_NEVER.flatMap(([never, why]) =>
      settings.filter((setting) => never.test(setting)).map((setting) => `"${setting.split(' = ')[0]}" ${why}`)),
  ];
}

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
    if (file.startsWith(RELAY)) failures.push(...relayProblems(text).map((problem) => `${file}: ${problem}`));
  }
  if (!files.some(({ path: file }) => file.startsWith(RELAY))) failures.push(`${RELAY}: no configuration was found`);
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
