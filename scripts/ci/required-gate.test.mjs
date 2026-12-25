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

test('the gate needs five jobs that exist, the client page among them', () => {
  assert.equal(needs.length, 5);
  assert.ok(needs.includes('client'));
  for (const name of needs) assert.match(workflow, new RegExp(`\\n  ${name}:\\n`));
});

test('the gate passes with exactly these jobs and says how many it saw', () => {
  const { status, stdout } = run(needs);
  assert.equal(status, 0);
  assert.match(stdout, /verified 5 jobs/);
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
    'Typecheck, tests, design system, and docs', 'Bridge and Relay compatibility (${{ matrix.os }})', 'Scan Git history for secrets',
  ]) assert.ok(workflow.includes(`\n    name: ${name}\n`), name);
  for (const system of ['windows-latest', 'macos-latest']) assert.ok(workflow.includes(`"os":"${system}"`), system);
});
