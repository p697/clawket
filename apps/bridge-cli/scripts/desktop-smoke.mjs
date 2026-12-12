// Runs a separately bundled Desktop main-process host under Node or Electron's Node mode.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const entry = fileURLToPath(import.meta.url);
const bundle = process.argv[2];
if (!bundle) throw new Error('Pass a bundled Clawket desktop host module');
if (!process.env.CLAWKET_DESKTOP_TEST_HOME) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'clawket-desktop-')));
  try {
    const result = spawnSync(process.execPath, [entry, resolve(bundle)], {
      timeout: 45000, stdio: 'inherit', env: {
        HOME: dir, USERPROFILE: dir, PATH: dir, TMPDIR: dir, TEMP: dir, TMP: dir,
        SYSTEMROOT: process.env.SYSTEMROOT, ELECTRON_RUN_AS_NODE: '1', CLAWKET_DESKTOP_TEST_HOME: dir,
      },
    });
    process.exitCode = result.status ?? 1;
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
} else {
  const dir = process.env.CLAWKET_DESKTOP_TEST_HOME;
  assert.equal(realpathSync(homedir()), dir);
  assert.equal(process.env.PATH, dir);
  const windows = process.platform === 'win32';
  const script = windows ? join(dir, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js')
    : join(dir, 'pi.cjs');
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(new URL('./fixtures/desktop-pi.cjs', import.meta.url), script);
  if (windows) writeFileSync(join(dir, 'pi.cmd'), '');
  else symlinkSync(script, join(dir, 'pi'));
  globalThis.fetch = () => { throw new Error('Unexpected fetch'); };
  const { createDesktopHost } = await import(pathToFileURL(bundle).href);
  const updates = [];
  const host = createDesktopHost((_id, event) => updates.push(event.payload?.type));
  const second = createDesktopHost(() => {});
  async function waitFor(type) {
    for (let i = 0; i < 500 && !updates.includes(type); i++) await sleep(10);
    assert.ok(updates.includes(type), 'Missing ' + type);
  }
  try {
    const row = await host.start('pi', dir);
    assert.equal(row.connected, true);
    assert.equal((await second.inventory()).some(item => item.id === row.id && item.connected), true);
    const [{ key: sessionKey }] = await host.call(row.id, 'sessions.list');
    await host.call(row.id, 'chat.send', { text: 'hello', sessionKey, idempotencyKey: 'smoke' });
    await waitFor('question_requested');
    const [question] = await second.call(row.id, 'questions.list', { sessionKey });
    await second.call(row.id, 'questions.respond', { sessionKey, questionId: question.id, value: 'blue' });
    await waitFor('run_finished');
    for (const type of ['run_started', 'tool_call', 'tool_call_update', 'question_resolved', 'agent_message_chunk']) {
      assert.ok(updates.includes(type), 'Missing ' + type);
    }
    await second.close();
    assert.equal((await host.call(row.id, 'health')).backend, 'pi');
  } finally { await second.close(); await host.close(); }
  console.log(JSON.stringify({ node: process.versions.node, electron: process.versions.electron,
    clients: 2, backend: 'pi', offlineFixture: true, updates }));
}
