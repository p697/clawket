/** A disposable local engine and the installed page. No Agent, user profile, relay or device is opened. */
import { app, protocol } from 'electron';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attach } from '@clawket/engine/client';
import { permissionModes, PERMISSION_MODE_ORDER, Refused } from '@clawket/inbox';
import type { Backend } from '../../packages/engine/src/backend';
import { serve } from '../../packages/engine/src/serve';
import { startEngine } from '../../packages/engine/src/start';
import { FakeBackend } from '../../packages/engine/test/fake-backend';
import { sampleTask } from '../../apps/mobile/src/screens/Onboarding/sample-task';
import zh from '../../apps/mobile/src/i18n/locales/zh-Hans/config.json';
import { createClientWindow } from '../../apps/desktop/src/client/window';
import { Vault } from '../../apps/desktop/src/client/vault';

protocol.registerSchemesAsPrivileged([{
  scheme: 'clawket-app', privileges: { secure: true, standard: true, supportFetchAPI: true, stream: true },
}]);
const inspection = process.env.CLAWKET_DEMO_CHECK;
app.setName('Clawket Demo');
const profile = process.env.HOME;
if (!profile || !process.argv.includes('--user-data-dir=' + profile) || !/[/\\]clawket-client-[a-zA-Z0-9]+$/.test(profile)) throw new Error('A disposable demo profile is required');
for (const name of ['appData', 'userData', 'sessionData', 'logs', 'crashDumps'] as const) app.setPath(name, profile);
app.commandLine.appendSwitch('use-mock-keychain');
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

  let first: (() => void) | undefined;
  function example(agent: string, index: number): Backend {
    const standing = agent === 'hermes' || agent === 'openclaw';
    const fixture = new FakeBackend({
      agent,
      seat: {
        ...(standing ? { place: 'person', members: [{ id: 'main', name: agent === 'openclaw' ? '截图助手' : '出行助手', ...{ main: true as const } }] } : { place: 'none' }),
        ...(agent === 'codex' && { modes: true as const }),
        takes: { images: false, files: false },
      },
      without: ['official', 'quit', 'permissions'],
    });
    const session = agent === 'openclaw' ? 'agent:main:main' : agent === 'hermes' ? 'main' : 'example-' + index;
    const at = Date.now() - (index + 1) * 60_000;
    const [title, task, result] = [
      [sample.title, sample.task, '找到了 12 张示例截图。'],
      ['周末徒步清单', '周六徒步带些什么？', '带上水、防晒、雨衣和一双合脚的鞋。出发前再看一下天气。'],
      ['修复搜索框的键盘操作', '用回车打开第一条搜索结果。', '现在按回车就能打开第一条结果。没有匹配项时，焦点会留在搜索框。'],
      ['梳理设置页', '哪些设置可以收在一起？', '建议把字号、头像和气泡样式放进「外观」，保留一个入口。'],
      ['整理书单', '把最近的书按主题整理一下。', '分成了旅行、人物传记、自然和设计四组。'],
      ['会议纪要', '提取下一步行动。', '周三前确认路线，周五检查物资。'],
    ][index];
    fixture.row(session, { title, at, preview: result, ...(standing && { person: 'main', main: true as const }) });
    fixture.write(session, 'user', task, { timestampMs: at - 1000 });
    fixture.write(session, 'assistant', result, { timestampMs: at });
    const pending = new Map<string, string>();
    fixture.after.send = () => {
      const sent = fixture.got.at(-1)!;
      setTimeout(() => {
        if (agent !== 'openclaw' || sent.session !== session || sent.text.trim() !== sample.task.trim()) {
          const answer = agent === 'hermes' ? '还可以带一盏头灯，日落前一小时开始下山。'
            : agent === 'codex' ? '已补上方向键导航。按 Esc 可以退出搜索。'
              : agent === 'openclaw' ? sample.hint : result;
          fixture.finish(sent.session, answer);
          return;
        }
        if (!pending.has(sent.session)) {
          const id = randomUUID();
          pending.set(sent.session, id);
          fixture.asks(sent.session, { id, type: 'approval', title: sample.question, kind: 'file', picks: ['once', 'deny'] });
        }
      }, 400);
    };
    if (index === 0) first = () => {
      const id = randomUUID();
      pending.set(session, id);
      fixture.begin(session);
      fixture.asks(session, { id, type: 'approval', title: sample.question, kind: 'file', picks: ['once', 'deny'] });
    };
    const backend: Backend = fixture;
    if (agent === 'codex') {
      const modes = new Map<string, string>();
      backend.permissions = async (key, choice, beforeWrite) => {
        if (choice !== undefined) {
          if (!PERMISSION_MODE_ORDER.some(id => id === choice)) throw new Refused({ say: 'error.unsupported' });
          beforeWrite?.();
          modes.set(key, choice);
        }
        return permissionModes({ mode: modes.get(key) ?? 'workspace', available: true, availableModes: PERMISSION_MODE_ORDER });
      };
    }
    backend.answer = async (key, id, choice) => {
      if (pending.get(key) !== id) return;
      pending.delete(key);
      fixture.finish(key, choice.pick === 'once' ? sample.result : '好的，示例截图留在原处。');
    };
    return backend;
  }

  const engine = await startEngine({
    home, by: 'desktop',
    serve: opened => serve(opened, {
      computer: 'Demo', user: home, backends: ['openclaw', 'hermes', 'codex', 'claude-code', 'pi', 'deepseek-harness'].map(example),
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
  first?.();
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
      await wait(1300);
      const screenshot = await win.webContents.capturePage();
      await writeFile(inspection, screenshot.resize({ width: 1190 }).toPNG());
      const until = async (test: string) => {
        for (let n = 0; n < 65; n++) {
          if (await inspect('Boolean(' + test + ')')) return;
          await wait(80);
        }
        throw new Error('Demo interaction failed: ' + test);
      };
      await until('document.querySelector("[data-pick=once]")');
      await inspect('document.querySelector("[data-pick=once]").click()');
      await until('document.body.innerText.includes(' + JSON.stringify(sample.result) + ')');
      await until('document.querySelector(".composer textarea:not(:disabled)")');
      await inspect(`(() => {
        const input = document.querySelector('.composer textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(sample.task)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await until('document.querySelector(".composer .sendMessage:not(:disabled)")');
      await inspect('document.querySelector(".composer .sendMessage").click()');
      await until('document.querySelector("[data-pick=deny]")');
      await inspect('document.querySelector("[data-pick=deny]").click()');
      await until('!document.querySelector("[data-pick=deny]")');
      await until('document.body.innerText.includes("好的，示例截图留在原处。")');
      await inspect('document.querySelector("[data-tab=all]").click()');
      await until('document.body.innerText.includes("梳理设置页")');
      await wait(500);
      const all = await win.webContents.capturePage();
      await writeFile(inspection + '.all.png', all.resize({ width: 1190 }).toPNG());
      if (process.env.CLAWKET_DEMO_CHECK_PERMISSIONS) {
        const click = async (selector: string) => {
          const element = 'document.querySelector(' + JSON.stringify(selector) + ')';
          await until(element);
          await inspect(element + '.click()');
        };
        const reply = async (id: string, text: string, result: string) => {
          await click('.row[data-key$="' + id + '"]');
          await until('document.querySelector(".composer textarea:not(:disabled)")');
          await inspect(`(() => {
            const input = document.querySelector('.composer textarea');
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(text)});
            input.dispatchEvent(new Event('input', { bubbles: true }));
          })()`);
          await click('.composer .sendMessage:not(:disabled)');
          await until('document.querySelector(".conv .scroll")?.innerText.includes(' + JSON.stringify(result) + ')');
        };
        await reply('hermes:main', '还有什么需要带的？', '带一盏头灯');
        await reply('codex:example-2', '再加上方向键。', '已补上方向键导航');
        if (await inspect('document.querySelector(".conv .scroll").innerText.includes("头灯")')) throw new Error('Crossed conversations');
        await click('[data-permissions]');
        await until('document.querySelector("[data-mode=workspace]")?.ariaPressed === "true"');
        await click('[data-mode="full-access"]');
        await until('document.querySelector(".permissions .wideBtn")');
        await until('document.querySelector(".permissions [data-sample]")');
        await wait(300);
        const warning = await win.webContents.capturePage();
        await writeFile(inspection + '.permissions.png', warning.resize({ width: 1190 }).toPNG());
        await click('.permissions .pill');
        await click('[data-mode="read-only"]');
        await until('!document.querySelector(".permissions")');
        await click('[data-permissions]');
        await until('document.querySelector("[data-mode=read-only]")?.ariaPressed === "true"');
        await click('[data-mode="workspace"]');
        await until('!document.querySelector(".permissions")');
        console.log('Confirmed permission review, cancelled full access and verified a read-only selection.');
        await inspect(`(() => {
          const input = document.querySelector('.composer textarea');
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '再试试键盘导航');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await click('[data-commands]');
        const archive = '[...document.querySelectorAll(".menu button")].find(b => b.innerText.trim() === "归档")';
        await until(archive);
        await inspect(archive + '.click()');
        const row = '.row[data-key$="codex:example-2"]';
        await until('!document.querySelector(' + JSON.stringify(row) + ')');
        await click('[data-archive-list]');
        const restore = '[data-restore$="codex:example-2"]';
        await until('document.querySelector(' + JSON.stringify(restore) + ')');
        await wait(350);
        const archived = await win.webContents.capturePage();
        await writeFile(inspection + '.archive.png', archived.resize({ width: 1190 }).toPNG());
        await click(restore);
        await until('document.querySelector(' + JSON.stringify(row) + ')');
        await click('.sheet header button');
        await until('!document.querySelector(".sheet")');
        await click('.row[data-key$="claude-code:example-3"]');
        await until('document.querySelector(".composer textarea")?.value === ""');
        await click(row);
        await until('document.querySelector(".composer textarea")?.value === "再试试键盘导航"');
        console.log('Archived and restored the same conversation with the draft intact.');
      }
      console.log('Loaded, approved, sent, declined and switched to all conversations in an isolated engine.');
      win.destroy();
    }
  }
}
