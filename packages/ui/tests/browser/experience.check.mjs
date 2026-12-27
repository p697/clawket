import assert from 'node:assert/strict';
import { openPage, runCheck, taken, waitFor } from './page.mjs';

runCheck('experience', async () => {
  const wide = await openPage({ width: 1180, height: 800 });
  await wide.load('experience');
  await waitFor(() => wide.run(() => !!document.querySelector('.composer textarea')), 'the first conversation');
  await wide.shoot('experience-wide');
  assert.deepEqual((await wide.inspect()).problems, []);
  assert.equal(await wide.run(() => !!window.scripted), false);
  await wide.tap('.row[data-key$="claude-code:home"]');
  await waitFor(() => wide.run(() => !!document.querySelector('.turn[data-turn="home/1"]')), 'the chosen example');
  await wide.run(() => document.querySelector('.composer textarea').focus());
  await wide.write('把营业时间放在菜单旁边');
  await wide.keys('Enter');
  await waitFor(() => wide.run(() => document.body.innerText.includes('不用你惦记。')), 'desktop keyboard reply');
  await wide.tap('.row[data-key$="claude-code:deploy"]');
  await waitFor(() => wide.run(() => !!document.querySelector('[data-pick=deny]')), 'approval beside the list');
  await wide.tap('[data-pick=deny]');
  await waitFor(() => wide.run(() => !document.querySelector('[data-pick=deny]')), 'decline in place');
  await wide.tap('[data-create]');
  await wide.tap('[data-recipient="desk/codex"]');
  await waitFor(() => wide.run(() => !!document.querySelector('.projectChip')), 'desktop project picker');
  await wide.tap('.projectChip');
  await wide.tap('[data-project="desk/cafe"]');
  await wide.run(() => document.querySelector('.begin textarea').focus());
  await wide.write('给菜单加上说明');
  await wide.keys('Enter');
  await waitFor(() => wide.run(() => document.querySelector('.turn .bubble')?.textContent === '给菜单加上说明'), 'new conversation beside the list');
  await waitFor(() => wide.run(() => document.querySelector('.turn .words')?.innerText.includes('说明放在菜名下面')), 'a menu description');
  await wide.shoot('experience-wide-created', true);
  await waitFor(() => wide.run(() => !!document.querySelector('.composer [data-permissions]')), 'offline permissions');
  await wide.tap('[data-permissions]');
  await waitFor(() => wide.run(() => !!document.querySelector('[data-mode=workspace][aria-pressed=true]')), 'the default choice');
  assert.match(await wide.run(() => document.querySelector('[data-sample]').innerText), /不会更改电脑的权限/);
  await wide.shoot('experience-permissions', true);
  await wide.tap('[data-mode=full-access]');
  await wide.tap('.permissions .pill');
  await wide.tap('[data-mode=read-only]');
  await waitFor(() => wide.run(() => !document.querySelector('.permissions')), 'a local choice');
  await wide.tap('[data-permissions]');
  await waitFor(() => wide.run(() => !!document.querySelector('[data-mode=read-only][aria-pressed=true]')), 'only the chosen preset');
  await wide.keys('Escape');
  await wide.settle();
  assert.deepEqual((await wide.inspect()).problems, []);
  wide.close();

  const page = await openPage({ width: 390, touch: true });
  await page.before(() => {
    window.heard = [];
    window.ReactNativeWebView = {
      postMessage(json) {
        const m = JSON.parse(json);
        window.heard.push(m);
        if (m.t === 'hello') window.__clawket(JSON.stringify({
          v: 1, run: 'isolated', t: 'boot', kind: 'phone', form: 'phone', os: 'ios', online: false,
          look: {
            mode: 'system', scheme: 'light', accent: 'mono', textScale: 1, chatFont: 1, reduceMotion: true,
            bubble: { style: 'solid', opacity: 1 }, avatars: true, usage: false,
            wallpaper: { kind: 'plain', blur: 0, dim: 0 },
          },
          insets: { top: 44, right: 0, bottom: 24, left: 0, keyboard: 0 },
          can: { pages: ['connections', 'connect'] }, language: 'zh-Hans', rtl: false,
          prefs: { demo: '1' }, links: [], sources: [], access: { full: true, canAdd: false, rules: [] },
        }));
      },
    };
  });
  await page.load('experience');
  assert.deepEqual(await page.run(() => Array.from(document.querySelectorAll('.home .top > button'), button =>
    button.matches('.projectButton') ? 'project' : button.hasAttribute('data-create') ? 'create' : 'unexpected')),
  ['project', 'create'], 'only example projects and new conversations are available in the header');
  await page.shoot('experience-list');
  await page.tap('.row[data-key$="claude-code:home"]');
  const has = (selector) => page.run((s) => !!document.querySelector(s), selector);
  await waitFor(() => has('.composer textarea'), 'the composer');
  await page.run(() => document.querySelector('.composer textarea').focus());
  await page.write('加上吧，周日晚上记得撤掉');
  await page.tap('.sendMessage');
  await waitFor(() => page.run(() => document.body.innerText.includes('不用你惦记。') && !document.body.innerText.includes('在写')), 'a reply on this device');
  await page.shoot('experience-reply');
  await page.keys('Escape');
  await page.settle();
  await page.tap('.row[data-key$="codex:map"]');
  await waitFor(() => has('.composer textarea'), 'bird map');
  await page.run(() => document.querySelector('.composer textarea').focus());
  await page.write('先别用地图服务，想办法错开这些点');
  await page.tap('.sendMessage');
  await waitFor(() => page.run(() => document.querySelector('.turn:last-of-type .words')?.innerText.includes('放大后再分开')), 'the map example answers about pins');
  assert.equal(await page.run(() => document.querySelector('.scroll').innerText.includes('营业时间')), false);
  await page.shoot('experience-map');
  await page.keys('Escape');
  await page.settle();
  await page.tap('.row[data-key$="claude-code:deploy"]');
  await waitFor(() => has('[data-pick=once]'), 'an approval');
  await page.shoot('experience-approval');
  await page.tap('[data-pick=once]');
  await waitFor(async () => !(await has('[data-pick=once]')), 'approval settled');
  await page.keys('Escape');
  await page.settle();
  await waitFor(() => page.run(() => {
    const row = document.querySelector('.row[data-key$="claude-code:deploy"]');
    return row && !row.innerText.includes('想运行发布命令');
  }), 'no pending approval in the list');
  await page.tap('[data-create]');
  await page.tap('[data-recipient="desk/codex"]');
  await waitFor(() => has('.projectChip'), 'project list');
  await page.tap('.projectChip');
  await page.tap('[data-project="desk/cafe"]');
  await page.run(() => document.querySelector('.begin textarea').focus());
  await page.write('菜单要再加一个选项');
  await page.shoot('experience-create');
  await page.tap('.begin .sendMessage');
  await waitFor(() => page.run(() => document.querySelector('.turn .bubble')?.textContent === '菜单要再加一个选项'), 'new conversation');
  await page.keys('Escape');
  await page.settle();
  await page.tap('.sampleBar button');
  const requests = await page.run(() => window.heard.filter((m) => !['hello', 'painted', 'nav', 'bars', 'haptic'].includes(m.t)));
  assert.deepEqual(requests.map((m) => [m.t, m.page?.name]), [['page', 'connect']]);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
  page.close();
  return 'offline examples on a phone and desktop: answer, approve and leave without passing content to the shell';
});
