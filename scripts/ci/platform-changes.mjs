#!/usr/bin/env node
// Select desktop compatibility and iOS simulator jobs. Uncertain input always runs the suites.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const DESKTOP_PREFIXES = [
  '.github/',
  'apps/bridge-cli/',
  'apps/desktop/',
  'apps/link-worker/',
  'apps/relay-registry/',
  'apps/relay-worker/',
  'packages/',
  'scripts/',
  'tests/',
];
// The client page arrives with its own CI job (docs/ci.md). Without this, every change to its
// wording or styles would run both systems. Its dependencies still count, through package-lock.json.
const NON_DESKTOP_PREFIX = 'packages/ui/';
// Root files that cannot change what the desktop jobs install, build or run.
const NON_DESKTOP_ROOT_FILE = /^(?:[^/]+\.md|LICENSE|\.gitignore|\.gitleaks\.toml|\.gitleaksignore)$/;

/** Paths the root postinstall runs; every desktop job executes them during npm ci. */
export function postinstallScripts(packageJson) {
  const command = packageJson?.scripts?.postinstall;
  if (typeof command !== 'string') return [];
  return [...command.matchAll(/\bnode\s+([^\s&|;]+\.m?js)\b/g)].map((match) => match[1]);
}

function validPaths(paths) {
  return Array.isArray(paths) && paths.length > 0 && paths.every((entry) => typeof entry === 'string' && entry.length > 0);
}

// These are the native workflow's positive path filters. A fixture used only
// by Swift package tests must not cause an iOS app build.
export const nativeInputs = [
  'packages/apple/', 'apps/ios/', 'tests/native-contract/', 'tests/compat/fixtures/v1/',
  'apps/mobile/src/connection/adapters/__fixtures__/openclaw-session-reset.json',
  'scripts/native-ios/', 'docs/native-ios/localization-inventory.json',
  '.github/workflows/native-apple.yml', 'scripts/ci/platform-changes.mjs',
];
export function needsSimulator(paths) {
  if (!validPaths(paths)) return true;
  const inputs = paths.filter(file => nativeInputs.some(input => file.startsWith(input)) && !file.endsWith('.md'));
  return inputs.length !== 1 || inputs[0] !== 'packages/apple/Tests/ClawketRuntimeTests/Fixtures/sdk-history.json';
}

export function affectsDesktop(paths, packageJson) {
  const installScripts = new Set(postinstallScripts(packageJson));
  if (!installScripts.size) return { desktop: true, matched: [], reason: 'unknown postinstall scripts' };
  if (!validPaths(paths)) {
    return { desktop: true, matched: [], reason: 'the changed paths could not be listed' };
  }
  const matched = paths.filter((entry) => (DESKTOP_PREFIXES.some((prefix) => entry.startsWith(prefix))
      && !entry.startsWith(NON_DESKTOP_PREFIX))
    || installScripts.has(entry)
    || (!entry.includes('/') && !NON_DESKTOP_ROOT_FILE.test(entry)));
  return { desktop: matched.length > 0, matched, reason: matched.length ? 'desktop paths changed' : 'no desktop paths changed' };
}

// Keep the protected name stable on Intel and on lightweight skips. The extra ARM
// run compares the same commit when changing CI and in the scheduled/manual suite.
export function macosMatrix(decision, compare) {
  const runDesktop = decision?.desktop !== false;
  const include = [{ os: 'macos-latest', suite: 'all', runner: runDesktop ? 'macos-26-intel' : 'ubuntu-latest', runDesktop }];
  if (runDesktop && compare) include.push({ os: 'macos-arm64', suite: 'all', runner: 'macos-26', runDesktop });
  return { include };
}

/** Every path the push or pull request touches, or null when git cannot say. A moved file counts at both ends. */
export function changedPaths(base, head, cwd = REPOSITORY_ROOT, event = 'pull_request') {
  if (!['pull_request', 'push'].includes(event)) return null;
  if (!/^[0-9a-f]{40}$/.test(base ?? '') || !/^[0-9a-f]{40}$/.test(head ?? '')) return null;
  try {
    // By default git lists a rename at its new path only, and quotes a path outside ASCII.
    const range = event === 'push' ? [base, head] : [`${base}...${head}`];
    return execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', ...range], { cwd, encoding: 'utf8' })
      .split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { BASE_SHA, HEAD_SHA, EVENT_NAME } = process.env;
  const paths = changedPaths(BASE_SHA, HEAD_SHA, REPOSITORY_ROOT, EVENT_NAME);
  process.stdout.write(`simulator=${needsSimulator(paths)}\n`);
  const manifest = JSON.parse(readFileSync(path.join(REPOSITORY_ROOT, 'package.json'), 'utf8'));
  const decision = affectsDesktop(paths, manifest);
  const compare = !paths?.length || (EVENT_NAME === 'pull_request' && paths.includes('.github/workflows/required-checks.yml'));
  if (paths) console.error(`checked ${paths.length} changed paths; ${decision.matched.length} affect the desktop Bridge`);
  for (const entry of decision.matched.slice(0, 20)) console.error(`  ${entry}`);
  console.error(`desktop jobs: ${decision.desktop ? 'run' : 'skip'} (${decision.reason})`);
  process.stdout.write(`desktop=${decision.desktop}\nmacos_matrix=${JSON.stringify(macosMatrix(decision, compare))}\n`);
}
