import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync(new URL('../../.github/workflows/required-checks.yml', import.meta.url), 'utf8');
const gate = workflow.slice(workflow.indexOf('\n  required:\n'));
const script = /node -e '\n([\s\S]*?)\n\s*'/.exec(gate)?.[1];
const needs = /\n    needs: \[([^\]]+)\]/.exec(gate)?.[1].split(', ') ?? [];

const run = (names, results = {}) => spawnSync(process.execPath, ['-e', script], {
  encoding: 'utf8',
  env: { NEEDS: JSON.stringify(Object.fromEntries(names.map((name) => [name, { result: results[name] ?? 'success' }]))) },
});

test('the gate requires all six parts, including the separate Bridge suite', () => {
  assert.deepEqual(needs, ['typecheck', 'mobile-tests', 'bridge', 'tests', 'compat', 'client']);
  for (const name of needs) assert.match(workflow, new RegExp(`\\n  ${name}:\\n`));
});

test('the gate passes with exactly these jobs and says how many it saw', () => {
  const { status, stdout } = run(needs);
  assert.equal(status, 0);
  assert.match(stdout, /verified 6 jobs/);
});

test('the gate fails with a job too few or too many', () => {
  assert.equal(run(needs.slice(1)).status, 1);
  assert.equal(run([...needs, 'another']).status, 1);
  assert.equal(run([]).status, 1);
});

test('the gate fails when any job did not succeed', () => {
  for (const name of needs) {
    for (const result of ['failure', 'cancelled', 'skipped']) {
      const { status, stderr } = run(needs, { [name]: result });
      assert.equal(status, 1);
      assert.match(stderr, new RegExp(`failed: ${name}`));
    }
  }
});

test('the four protected check names stay', () => {
  for (const name of [
    'Typecheck, tests, design system, and docs', 'Bridge and Relay compatibility (${{ matrix.os }})',
    'Bridge and Relay compatibility (windows-latest)', 'Scan Git history for secrets',
  ]) assert.ok(workflow.includes(`\n    name: ${name}\n`), name);
  assert.ok(workflow.includes('"os":"macos-latest"'));
});

test('Windows requires a successful matrix or an explicitly requested skip', () => {
  const windows = workflow.slice(workflow.indexOf('\n  windows:\n'), workflow.indexOf('\n  macos:\n'));
  const check = windows.split('run: |\n')[1];
  assert.match(windows, /needs: \[changes, windows-tests\]/);
  assert.match(windows, /needs.changes.result == 'success' && needs.changes.outputs.desktop == 'false'/);
  for (const RESULT of ['success', 'skipped', 'failure', 'cancelled', '', 'unknown']) {
    for (const SKIP of ['true', 'false']) {
      const { status } = spawnSync('bash', ['-ec', check], { env: { RESULT, SKIP } });
      assert.equal(status === 0, RESULT === 'success' || (SKIP === 'true' && RESULT === 'skipped'));
    }
  }
});

test('both Windows halves run and macOS uses their combined steps', () => {
  assert.match(workflow, /suite: \[bridge, replay\]/);
  assert.match(workflow, /steps: \*desktop-steps/);
  const common = workflow.slice(workflow.indexOf('steps: &desktop-steps'), workflow.indexOf('\n  windows:\n'));
  for (const [excluded, commands] of [
    ['replay', ['npm run bridge:build', 'npm run bridge:test:built', 'npm run link:test', 'node --test scripts/bridge/local-model-supervisor.test.mjs']],
    ['bridge', ['npm run engine:test', 'npm run test:compat', 'npm run --workspace @clawket/desktop client:package -- --smoke', 'npx vitest run tests/integration/local-model.e2e.test.ts']],
  ]) {
    for (const command of commands) assert.ok(common.includes(`- run: ${command}\n        if: matrix.runDesktop && matrix.suite != '${excluded}'`), command);
  }
});

test('Linux splits the required scripts without repeating the Bridge suite', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url)));
  assert.equal(scripts['test:required'], 'npm run test:required:mobile && npm run bridge:test:required && npm run test:required:rest');
  assert.doesNotMatch(scripts['test:required:rest'], /bridge:test:required/);
  for (const script of ['check:static', 'typecheck', 'test:required:mobile', 'bridge:test:required', 'test:required:rest']) {
    assert.equal(workflow.split(`- run: npm run ${script}`).length, 2, script);
  }
});
