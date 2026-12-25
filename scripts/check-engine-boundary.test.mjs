import assert from 'node:assert/strict';
import test from 'node:test';
import { checkEngine, problemsOf } from './check-engine-boundary.mjs';

const IMPORT = "import { ClaudeService, type CodexService } from '@clawket/bridge-runtime/engine';\n";
const problems = (text, path = 'packages/engine/src/hub.ts') => problemsOf({ path, text });

test('refuses every way to a private member or a replaced method of bridge-runtime', () => {
  const samples = {
    'an any assertion': "(service as any).records;",
    'an any type': 'let service: any;',
    'an any argument': 'const list: Array<any> = [];',
    'an angle bracket assertion': 'const x = (<any>service);',
    'a double assertion': 'const x = service as unknown as { records: string[] };',
    'a bracketed name': "service['records'];",
    'a hidden error': '// @ts-expect-error\nservice.records;',
    'a replaced method': `${IMPORT}const service = new ClaudeService();\nservice.send = () => {};`,
    'a replaced method of a field': `${IMPORT}class Hub { constructor(private codex: CodexService) {} go() { this.codex.send = undefined; } }`,
    'a replaced prototype method': `${IMPORT}ClaudeService.prototype.send = () => {};`,
    'a counter of its own': `${IMPORT}function f(codex: CodexService) { codex.limits.most += 1; }`,
    'Object.assign': `${IMPORT}const service = new ClaudeService();\nObject.assign(service, { send() {} });`,
    'Object.defineProperty': `${IMPORT}const service = new ClaudeService();\nObject.defineProperty(service, 'send', {});`,
    'a subclass': `${IMPORT}class Mine extends ClaudeService {}`,
  };
  for (const [name, text] of Object.entries(samples)) assert.equal(problems(text).length, 1, `${name}: ${problems(text).join('; ')}`);
  console.log(`refused ${Object.keys(samples).length} ways around the public members`);
});

test('leaves ordinary code alone', () => {
  const text = `${IMPORT}
    const service = new ClaudeService();
    const mine = { at: 1 }; mine.at = 2; Object.assign(mine, { at: 3 });
    class Hub { service = new ClaudeService(); list: string[] = []; start() { this.service = service; this.list = []; } }
    const how = 'open', word = 'reg', header = record['x-clawket'], first = list[0], value = JSON.parse('1') as unknown;
    const said = "any of these, as any person would say";`;
  assert.deepEqual(problems(text), []);
});

test('lets only src/platform start and name programs', () => {
  const samples = ["import { execFile } from 'node:child_process';", "import cp from 'child_process';", "run('/usr/sbin/scutil');", "run('/bin/ps');", "run('PowerShell.exe');", 'run(`xdg-open`);'];
  for (const text of samples) {
    assert.equal(problems(text).length, 1, text);
    assert.deepEqual(problems(text, 'packages/engine/src/platform/open.ts'), [], text);
  }
  assert.equal(problems("import { execFile } from 'node:child_process';", 'packages/engine/src/platform-like.ts').length, 1);
});

test('names file and line, and refuses broken or missing input', () => {
  assert.match(problems('\n\nlet x: any;')[0], /^packages\/engine\/src\/hub\.ts:3: `any`/);
  assert.match(problems('const x = {;')[0], /^packages\/engine\/src\/hub\.ts: /);
  const engine = { path: 'packages/engine/src/client.ts', text: 'export {};' };
  assert.deepEqual(checkEngine([engine, { path: 'packages/engine/src/index.test.ts', text: 'let x: any;' }]), { files: 1, platform: 0, failures: [] });
  assert.match(checkEngine([{ ...engine, path: 'packages/engine/src/index.ts' }]).failures[0], /client was not found/);
  assert.match(checkEngine([]).failures[0], /no source files/);
  assert.match(checkEngine([{ path: 'packages/engine/src/index.test.ts', text: '' }]).failures[0], /no source files/);
});

test('keeps Agent code out of the client, however far away it is loaded', () => {
  const failures = (client, others = {}) => checkEngine(
    Object.entries({ 'client.ts': client, ...others }).map(([name, text]) => ({ path: `packages/engine/src/${name}`, text })),
  ).failures;
  const runtime = "import { CodexService } from '@clawket/bridge-runtime/engine';";
  assert.match(failures(runtime)[0], /client\.ts: the client may not load @clawket\/bridge-runtime\/engine/);
  const far = { 'owner/lock.ts': "export * from '../platform';", 'platform/index.ts': "export { a } from './a';", 'platform/a.ts': runtime };
  assert.match(failures("import { lock } from './owner/lock';", far)[0], /client\.ts > owner\/lock\.ts > platform\/index\.ts > platform\/a\.ts: the client/);
  for (const loads of ["const hub = import('./hub');", "const hub = require('./hub');", "import './hub';", "import { type A, b } from './hub';"]) {
    assert.equal(failures(loads, { 'hub.ts': runtime }).length, 1, loads);
  }
  for (const types of ["import type { Hub } from './hub';", "import { type Hub } from './hub';", "export type { Hub } from './hub';", "import { version } from '../package.json';"]) {
    assert.deepEqual(failures(types, { 'hub.ts': runtime }), [], types);
  }
  assert.match(failures("import { gone } from './gone';")[0], /\.\/gone was not found/);
});
