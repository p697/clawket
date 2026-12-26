/** A disposable local engine and the installed page. No Agent, user profile, relay or device is opened. */
import { app, protocol } from 'electron';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attach } from '@clawket/engine/client';
import type { Backend } from '../../../packages/engine/src/backend';
import { serve } from '../../../packages/engine/src/serve';
import { startEngine } from '../../../packages/engine/src/start';
import { FakeBackend } from '../../../packages/engine/test/fake-backend';
import { sampleTask } from '../../mobile/src/screens/Onboarding/sample-task';
import zh from '../../mobile/src/i18n/locales/zh-Hans/config.json';
import { createClientWindow } from '../src/client/window';
import { Vault } from '../src/client/vault';

protocol.registerSchemesAsPrivileged([{
  scheme: 'clawket-app', privileges: { secure: true, standard: true, supportFetchAPI: true, stream: true },
}]);
const inspection = process.env.CLAWKET_DEMO_CHECK;
app.setName('Clawket Demo');
app.commandLine.appendSwitch('lang', 'zh-CN');
if (inspection) app.dock?.hide();
void run().catch(error => {
  console.error(error instanceof Error ? error.message : 'Desktop test failed');
  app.exit(1);
});

async function run() {
  await app.whenReady();
  const words: Record<string, string> = zh;
  const sample = sampleTask(text => words[text] ?? text);
  const home = join(app.getPath('userData'), 'demo-' + randomUUID());

  function example(agent: string, index: number): Backend {
    const fixture = new FakeBackend({ agent, seat: { place: 'none', takes: { images: false, files: false } }, without: ['official', 'quit', 'permissions'] });
    const session = 'example-' + index;
    const at = Date.now() - (index + 1) * 60_000;
    const [title, task, result] = [
      [sample.title, sample.task, sample.hint],
      ['周末徒步清单', '周六徒步带些什么？', '带上水、防晒、雨衣和一双合脚的鞋。出发前再看一下天气。'],
      ['修复搜索框的键盘操作', '用回车打开第一条搜索结果。', '现在按回车就能打开第一条结果。没有匹配项时，焦点会留在搜索框。'],
      ['梳理设置页', '哪些设置可以收在一起？', '建议把字号、头像和气泡样式放进「外观」，保留一个入口。'],
      ['整理书单', '把最近的书按主题整理一下。', '分成了旅行、人物传记、自然和设计四组。'],
      ['会议纪要', '提取下一步行动。', '周三前确认路线，周五检查物资。'],
    ][index];
    fixture.row(session, { title, at, preview: result });
    fixture.write(session, 'user', task, { timestampMs: at - 1000 });
    fixture.write(session, 'assistant', result, { timestampMs: at });
    const pending = new Map<string, string>();
    fixture.after.send = () => {
      const sent = fixture.got.at(-1)!;
      setTimeout(() => {
        if (!pending.has(sent.session)) {
          const id = randomUUID();
          pending.set(sent.session, id);
          fixture.asks(sent.session, { id, type: 'approval', title: sample.question, kind: 'file', picks: ['once', 'deny'] });
        }
      }, 400);
    };
    const backend: Backend = fixture;
    backend.answer = async (key, id, choice) => {
      if (pending.get(key) !== id) return;
      pending.delete(key);
      fixture.finish(key, choice.pick === 'once' ? sample.result : sample.hint);
    };
    return backend;
  }

  const engine = await startEngine({
    home, by: 'desktop',
    serve: opened => serve(opened, {
      user: home, backends: ['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness'].map(example),
      places: { of: () => undefined }, addresses: async () => [], proxy: async () => undefined,
      relay: { origin: 'http://127.0.0.1:1', as: { origin: 'https://relay.invalid' } }, log: () => {},
    }),
  });
  if (!engine) throw new Error('Cannot start example');
  const win = await createClientWindow({
    dir: fileURLToPath(new URL('.', import.meta.url)), demo: true, show: !inspection, vault: new Vault('unused'),
    attach: async () => (await attach(home))!,
  });
  win.setTitle(sample.title);
  win.once('closed', () => { void engine.stop().finally(() => app.quit()); });

  if (inspection) {
    const inspect = (script: string) => win.webContents.executeJavaScript(script);
    let ready = false;
    for (let attempt = 0; attempt < 120 && !ready; attempt++) {
      await wait(80);
      ready = await inspect("document.body.innerText.includes(" + JSON.stringify(sample.title) + ")");
    }
    if (!ready) {
      console.error('Demo conversations failed to load.', await inspect('document.body.innerText.slice(0,500)'));
      await engine.stop();
      app.exit(1);
    } else {
      const screenshot = await win.webContents.capturePage();
      await writeFile(inspection, screenshot.toPNG());
      console.log('Loaded sample conversations in an isolated engine.');
      win.destroy();
    }
  }
}
