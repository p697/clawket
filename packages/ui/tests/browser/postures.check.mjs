// Look past the inbox. A page can be scrollable while its only way out is behind the keyboard.
import assert from 'node:assert/strict';
import { start } from './create-scene.mjs';
import { openPage, runCheck } from './page.mjs';
import { boxOf, choose, finish, has, row, shown, tab } from './steps.mjs';

const rail = { right: 84, bottom: 34 };
const portrait = { top: 82, bottom: 34 };
const fold = (width, height, axis) => ({ width, height, axis, start: 455.5, end: 495.5 });
const windows = [
  ['cover', 466, 678, rail],
  ['portrait', 669, 951, portrait],
  ['flat', 951, 669, rail],
  ['book', 951, 669, { ...rail, division: fold(951, 669, 'x') }],
  ['table', 669, 951, { ...portrait, division: fold(669, 951, 'y') }],
  ['half', 469, 669, { left: 84, bottom: 34 }],
];

async function check([name, width, height, insets]) {
  const page = await openPage({ width, height, touch: true });
  const shot = async (step) => {
    await page.shoot(name + '-' + step, true);
    const { problems } = await page.inspect();
    assert.deepEqual(problems, [], name + ' ' + step + ' ' + problems.join(', '));
  };
  const reachable = async (selector) => {
    const { x, y } = await boxOf(page, selector);
    assert.ok(await page.run((name, x, y) => document.querySelector(name).contains(document.elementFromPoint(x, y)), selector, x, y),
      name + ' cannot reach ' + selector + ' at ' + x + ',' + y);
    assert.ok(x >= (insets.left ?? 0) && x <= width - (insets.right ?? 0));
  };
  const tap = async (selector) => {
    await page.run((name) => {
      const button = document.querySelector(name);
      if (!button) throw new Error('Missing ' + name);
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, selector);
    await page.settle();
    await reachable(selector);
    await page.tap(selector);
  };
  const load = () => page.load('phone-scripted', {
    kind: 'phone', language: 'zh-Hans', from: 'connection', calm: true, insets,
    can: { classic: true, pages: ['connections', 'account'], camera: true, library: true, files: true },
  });
  const close = () => tap('.sheet header button');
  await load();
  await shot('list');
  await tap('.projectButton');
  await shot('projects');
  await tap('.sheet .choiceRow');
  await shot('filtered');
  await tap('.projects button');
  await tap('.lefts');
  await shot('quota');
  await close();
  await tap('.who');
  await shot('agents');
  await page.keys('Escape');
  await tap('.home header > button[aria-haspopup=menu]');
  assert.ok(await has(page, '.menu'));
  await shot('devices');
  await tap('.menu button:last-of-type');
  assert.ok(await has(page, '.sheetBody .wideBtn'));
  await shot('classic');
  await close();
  await tap(tab('working'));
  await shot('work');
  await tap(tab('all'));
  await shot('all');
  await tap('.tabs > .ib');
  await page.write('首页');
  await shot('search');
  await load();
  const key = 'claude-code:home';
  const { x, y } = await boxOf(page, row(key));
  await page.menu([x, y]);
  await shot('actions');
  await choose(page, '.menu button', '改名字');
  await shot('rename');
  await close();
  await tap(row(key));
  await shown(page);
  await shot('chat');
  await tap('.conv .top button[aria-label="在对话里找"]');
  await page.write('价格');
  await shot('find');
  await close();
  await tap('.composeLine > button:first-child');
  await shot('attachments');
  await close();
  await page.run((key) => {
    const { source } = window.scripted;
    const approval = {
      type: 'approval', id: 'menu', kind: 'command', title: '检查更新后的菜单', detail: 'cat menu.txt',
      where: '/project', picks: ['deny', 'once'],
    };
    source.tell({ t: 'conv', conv: { ...source.read(key), asks: [approval], asOf: Date.now() } });
  }, key);
  await page.settle();
  await shot('approval');
  await reachable('[data-pick=once]');
  await start(page, 'two', insets);
  await tap('[data-create]');

  await tap('[data-recipient="desk/claude-code"]');
  await page.run(() => document.querySelector('.claudeInfo .wideBtn').scrollIntoView({ block: 'nearest' }));
  await page.settle();
  await shot('info');
  await tap('.claudeInfo .wideBtn');
  await shot('create');
  await tap('.projectChip');
  await shot('folders');
  await tap('[data-project="desk/shop"]');
  await tap('.modelChip:not(.projectChip)');
  await choose(page, '.models .choiceRow', 'Workshop');
  await shot('model');
  await tap('.models .wideBtn');
  await page.run(() => document.querySelector('.begin textarea').focus());
  await page.write('把营业时间放到首页，周末加上市集提醒。');
  await page.set({ insets: { bottom: 0, keyboard: 320 } });
  await shot('keyboard');
  await reachable('.begin .sendMessage');
  if (height < 800) {
    await tap('.currentRecipient');
    assert.ok(await has(page, '.choices input'));
    await shot('recipients');
    await close();
  }
  assert.ok((await boxOf(page, '.begin textarea')).bottom <= height - 320);
  finish(page);
}

runCheck('postures', async () => {
  for (const size of windows) await check(size);
  return 'cover, portrait, flat, book, tabletop and half window through filters, search, approval and creation';
});
