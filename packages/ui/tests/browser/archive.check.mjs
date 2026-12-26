import { runCheck, waitFor } from './page.mjs';
import { boxOf, choose, finish, has, row, same, shown, start, tab } from './steps.mjs';

const archive = '[data-archive-list]';
const week = row('codex:week');
const restore = '[data-restore="notebook/codex:week"]';
const remove = '[data-confirm-change=remove]';
const wait = (page, selector) => waitFor(() => has(page, selector), selector).then(page.settle);
const scroll = async (page, selector) => {
  await page.run((name) => document.querySelector(name).scrollIntoView({ block: 'center' }), selector);
  await page.settle();
};
const menu = async (page) => {
  await scroll(page, week);
  const { x, y } = await boxOf(page, week);
  await page.menu([x, y]);
  await wait(page, '.menu button');
};

async function findAgain() {
  const page = await start({ language: 'zh-Hans', scene: 'two' });
  await page.tap(tab('all'));
  await page.run(() => {
    window.sent = [];
    for (const source of window.scripted.sources) {
      const { ask } = source;
      let first = true;
      source.ask = async (name, data) => {
        if (name === 'archive') window.sent.push([source.id, data.key, data.on]);
        if (name === 'list' && data.of === 'archived') {
          window.sent.push([source.id, data.of, data.cursor]);
          if (source.id === 'desk' && first) {
            first = false;
            throw new Error('temporarily offline');
          }
          if (source.id === 'notebook' && !data.cursor) return { items: [], asOf: Date.now(), cursor: '0' };
        }
        return ask(name, data);
      };
    }
    window.scripted.host.tell({ t: 'draft', key: 'notebook/codex:week', draft: { text: '留在原来的对话' } });
  });
  await menu(page);
  await choose(page, '.menu button', '归档');
  await waitFor(async () => !(await has(page, week)), 'archived outside the list');
  same(await page.run(() => window.sent), [['notebook', 'codex:week', true]], 'no reading before opening');
  await scroll(page, archive);
  await page.tap(archive);
  await wait(page, '.archive [role=alert]');
  await page.tap('.archive:nth-child(2) .pill');
  await wait(page, restore);
  await page.tap('.archive:first-child .pill');
  await waitFor(async () => !(await has(page, '.archive [role=alert]')), 'another computer can retry separately');
  same(await page.run(() => window.sent.filter(([id, of]) => id === 'notebook' && of === 'archived').length), 2);
  await page.shoot('archive', true);
  same((await page.inspect()).problems, []);
  await page.run(() => window.scripted.sources[1].fall());
  await waitFor(async () => !(await has(page, restore)), 'restore is unavailable while disconnected');
  await page.run(() => window.scripted.sources[1].rise());
  await wait(page, '.archive:nth-child(2) .pill');
  await page.tap('.archive:nth-child(2) .pill');
  await wait(page, restore);
  await page.tap(restore);
  await wait(page, week);
  same(await page.run(() => window.sent.at(-1)), ['notebook', 'codex:week', false]);
  await page.keys('Escape');
  await page.settle();
  await scroll(page, week);
  await page.tap(week);
  await shown(page);
  same(await page.run(() => document.querySelector('.composer textarea').value), '留在原来的对话');
  await page.tap('[data-commands]');
  await choose(page, '.menu button', '归档');
  await waitFor(async () => !(await has(page, week)), 'archive from the conversation');
  await page.tap('[data-commands]');
  await choose(page, '.menu button', '取消归档');
  await wait(page, week);
  finish(page);
}

async function protect() {
  const page = await start({ language: 'zh-Hans' });
  await page.tap(tab('all'));
  await page.run(() => {
    const { source } = window.scripted;
    const key = 'codex:week';
    const off = source.on((event) => {
      if (event.t !== 'hello') return;
      off();
      const host = { ...event.host, can: { ...event.host.can, remove: true, reset: true } };
      queueMicrotask(() => source.tell({ ...event, host }));
    });
    source.rise();
    window.update = (part) => source.tell({ t: 'item', item: {
      ...source.read(key).item, may: ['remove', 'reset'], removeKind: 'delete', ...part,
    } });
    window.changes = [];
    const { ask } = source;
    source.ask = async (name, data) => {
      if (!['remove', 'reset'].includes(name)) return ask(name, data);
      window.changes.push([name, data.key]);
      if (name === 'remove') source.tell({ t: 'gone', key, why: 'removed' });
      return {};
    };
  });
  await page.run(() => window.update({}));
  await menu(page);
  await choose(page, '.menu button', '删除');
  await wait(page, remove);
  same(await page.run(() => document.querySelector('.confirmChange').innerText.includes('草稿和排队中的消息也会一起删除')), true);
  await page.run(() => window.scripted.host.tell({ t: 'draft', key: 'desk/codex:week', draft: { text: 'pending' } }));
  await wait(page, remove + ':disabled');
  await page.shoot('delete-protected', true);
  await page.run(() => {
    window.scripted.host.tell({ t: 'draft', key: 'desk/codex:week' });
    window.update({ queued: 1 });
  });
  await page.settle();
  same(await has(page, remove + ':disabled'), true);
  await page.run(() => window.update({ removeKind: 'hide' }));
  await page.settle();
  same(await has(page, remove + ':disabled'), true, 'the action changed');
  await page.keys('Escape');
  await page.settle();
  await menu(page);
  await choose(page, '.menu button', '清空');
  await page.tap('[data-confirm-change=reset]');
  await waitFor(async () => !(await has(page, '.confirmChange')), 'reset once');
  await menu(page);
  await choose(page, '.menu button', '移除');
  await wait(page, remove + ':enabled');
  same(await page.run(() => document.querySelector('.confirmChange').innerText.includes('电脑上的对话还在')), true);
  same(await page.run(() => window.changes), [['reset', 'codex:week']]);
  await page.tap(remove);
  await waitFor(async () => !(await has(page, week)), 'removed exactly once');
  same(await page.run(() => window.changes), [['reset', 'codex:week'], ['remove', 'codex:week']]);
  finish(page);
}

async function viewOnly() {
  const page = await start({ language: 'ar', scheme: 'dark', textScale: 1.6 }, { width: 390, touch: true });
  await page.tap(tab('all'));
  await page.run(async () => {
    const { source } = window.scripted;
    await source.ask('archive', { key: 'codex:week', on: true });
    const off = source.on((event) => {
      if (event.t !== 'hello') return;
      off();
      queueMicrotask(() => source.tell({ ...event, me: { ...event.me, write: false } }));
    });
    source.rise();
  });
  await scroll(page, archive);
  await page.tap(archive);
  await wait(page, '[data-archived]');
  same(await has(page, '[data-restore]'), false);
  same((await page.inspect()).problems, []);
  await page.shoot('archive-rtl', true);
  await page.tap('[data-archived]');
  await shown(page);
  same(await has(page, '[data-commands]'), false);
  finish(page);
}

runCheck('archive', async () => {
  await findAgain();
  await protect();
  await viewOnly();
  return 'restore on one computer, read only on another, confirm a fresh action with no unsent work';
});
