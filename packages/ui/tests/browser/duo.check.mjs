// Measured iOS geometry, scripted shell, real page. A fold need not fire a window resize.
import assert from 'node:assert/strict';
import { openPage, runCheck, speak, waitFor } from './page.mjs';
import { boxOf, finish, gone, has, row, shown } from './steps.mjs';

const book = { width: 951, height: 669, axis: 'x', start: 455.5, end: 495.5 };
const options = { kind: 'phone', from: 'connection', language: 'zh-Hans', insets: { right: 84, bottom: 34 } };
const field = '.composer textarea';
const clear = async (page) => assert.deepEqual((await page.inspect()).problems, []);

async function fold() {
  const page = await openPage({ width: 951, height: 669, touch: true });
  await page.load('phone-scripted', options);
  assert.deepEqual(await page.run(() => window.scripted.source.asked), []);
  await page.tap(row('claude-code:home'));
  await shown(page);
  await page.run((name) => {
    window.editor = document.querySelector(name);
    window.editor.focus();
  }, field);
  const draft = '把这次的调整整理成一份清单';
  await page.write(draft);
  await page.run(() => window.editor.setSelectionRange(1, 6));
  const editing = async () => assert.deepEqual(await page.run((name) => {
    const editor = document.querySelector(name);
    return [editor === window.editor, editor === document.activeElement, editor.value, editor.selectionStart, editor.selectionEnd];
  }, field), [true, true, draft, 1, 6]);
  await page.shoot('flat', true);
  await page.run((division) => {
    const { host } = window.scripted;
    host.insets = { ...host.insets, division };
    host.tell({ t: 'insets', insets: host.insets });
  }, book);
  await page.settle();
  assert.equal((await boxOf(page, '.left')).right, book.start);
  assert.equal((await boxOf(page, '.right')).left, book.end);
  await editing();
  await clear(page);
  await page.shoot('book', true);

  // Inset alone crosses the readable width threshold. Stale fold data must not divide the cover.
  await page.set({ insets: { left: 32 } });
  assert.equal((await boxOf(page, '.right')).left, 32);
  await editing();
  await page.resize(466, 678);
  await page.set({ insets: { left: 0, bottom: 0, keyboard: 275 } });
  await editing();
  assert.ok((await boxOf(page, field)).bottom <= 678 - 275);
  await page.set({ insets: { bottom: 34, keyboard: 0 } });
  await page.shoot('outside', true);
  await page.resize(951, 669);
  await editing();
  await page.tap('.conv .top button[aria-label="在对话里找"]');
  await waitFor(() => has(page, '.sheet .finder input'), 'the conversation search field');
  await page.shoot('finder', true);
  assert.ok((await boxOf(page, '.sheet')).left >= book.end);
  await page.write('Clawket');
  await page.resize(466, 678);
  assert.equal(await page.run(() => document.querySelector('.finder input')?.value), 'Clawket');
  assert.ok((await boxOf(page, '.sheet')).right <= 382);
  await page.shoot('cover', true);
  await page.run(() => window.scripted.host.tell({ t: 'back' }));
  await waitFor(() => page.run(() => !document.querySelector('.sheet')), 'sheet to close first');
  assert.equal(await page.run((name) => document.querySelector(name) === window.editor, field), true);
  assert.deepEqual(await page.run(() => window.scripted.source.asked.filter((one) => /^(conv|send) /.test(one))), ['conv claude-code:home']);
  await page.resize(951, 669);
  await speak(page, 'ar');
  await page.set({ scheme: 'dark' });
  assert.equal((await boxOf(page, '.left')).left, book.end);
  assert.equal((await boxOf(page, '.right')).right, book.start);
  await clear(page);
  await page.shoot('rtl', true);
  await page.tap('.who');
  assert.ok((await boxOf(page, '.menu')).left >= book.end);
  await page.keys('Escape');
  await page.set({ textScale: 1.4 });
  assert.equal((await boxOf(page, '.right')).right, book.start);
  await page.set({ insets: { division: null } });
  assert.equal((await boxOf(page, '.right')).width, 867);
  await clear(page);
  finish(page);
}

async function reading() {
  const page = await openPage({ width: 951, height: 669, touch: true });
  await page.load('phone-scripted', { ...options, calm: true });
  const key = 'claude-code:home';
  await page.run(() => { window.scripted.host.os = 'ios'; });
  await page.tap(row(key));
  await shown(page);
  await page.run((key) => {
    const { source } = window.scripted;
    const turns = Array.from({ length: 20 }, (_, i) => ({
      id: 'r' + i, me: { at: Date.now(), text: '问题 ' + i },
      reply: [{ id: 'a', text: '横向空间改变时这段文字会重新换行。'.repeat(8) }],
    }));
    source.tell({ t: 'conv', conv: { ...source.read(key), turns, asOf: Date.now() } });
  }, key);
  await page.settle();
  await page.run(() => {
    window.scripted.host.set({ insets: { keyboard: 312, bottom: 0 } });
    document.querySelector('.scroll').dispatchEvent(new Event('scroll'));
  });
  await page.settle();
  const gap = await page.run(() => {
    const list = document.querySelector('.scroll');
    return list.scrollHeight - list.clientHeight - list.scrollTop;
  });
  assert.ok(Math.abs(gap) < 1, 'a keyboard scroll before resize must not detach the newest reply');
  await page.run(() => {
    const list = document.querySelector('.scroll');
    list.scrollTop -= 300;
    list.dispatchEvent(new Event('scroll'));
  });
  await page.settle();
  assert.ok(await page.run(() => {
    const list = document.querySelector('.scroll');
    return list.scrollHeight - list.clientHeight - list.scrollTop < 1;
  }), 'ignore a stale WebKit offset during keyboard presentation');
  await page.run(() => {
    const list = document.querySelector('.scroll');
    list.dispatchEvent(new Event('touchstart'));
    list.scrollTop -= 300;
    list.dispatchEvent(new Event('scroll'));
    list.dispatchEvent(new Event('touchend'));
  });
  await page.settle();
  assert.ok(await page.run(() => !!document.querySelector('.latest')), 'a finger can still scroll immediately');
  await page.set({ insets: { keyboard: 0, bottom: 34 } });
  const offset = (align = false) => page.run((align) => {
    const list = document.querySelector('.scroll');
    const bubble = document.querySelector('[data-turn=r7] .bubble');
    const top = () => bubble.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (align) list.scrollTop += top() - 72;
    return top();
  }, align);
  const before = await offset(true);
  await page.settle();
  await page.set({ insets: { division: book } });
  assert.ok(Math.abs(await offset() - before) <= 1, 'reading position on the inner display');
  await page.resize(466, 678);
  await page.tell({ t: 'live', key, live: { runId: 'run', text: '新回复', steps: 2, startedAt: Date.now(), said: [] } });
  assert.ok(Math.abs(await offset() - before) <= 1, 'reading position during a live reply on the cover');
  await page.set({ insets: { keyboard: 312, bottom: 0 } });
  const jump = await boxOf(page, '.latest .ib');
  assert.ok(jump.top >= (await boxOf(page, '.scroll')).bottom);
  assert.ok(jump.right <= (await boxOf(page, '.writing')).left);
  await page.set({ insets: { keyboard: 0, bottom: 34 } });
  await page.resize(951, 669);
  assert.ok(Math.abs(await offset() - before) <= 1, 'reading position after reopening');
  finish(page);
}

async function rail() {
  const page = await openPage({ width: 466, height: 678, touch: true, fingers: true });
  await page.load('phone-scripted', { ...options, calm: true });
  await page.tap('.lefts');
  await page.shoot('quota', true);
  assert.equal((await boxOf(page, '.sheet')).right, 382);
  await page.set({ insets: { left: 84, right: 0 } });
  assert.equal((await boxOf(page, '.sheet')).left, 84);
  await page.tap('.sheet .ib');
  await page.tap('.who');
  await page.set({ insets: { left: 0, right: 84 } });
  assert.ok((await boxOf(page, '.menu')).right <= 382);
  await page.set({ insets: { left: 84, right: 0 } });
  assert.ok((await boxOf(page, '.menu')).left >= 84);
  await page.keys('Escape');
  await page.tap(row('claude-code:home'));
  await shown(page);
  await page.finger([[90, 300], [350, 300]]);
  await gone(page);
  finish(page);
}

async function tabletop() {
  const page = await openPage({ width: 669, height: 951, touch: true });
  await page.load('phone-scripted', { ...options, insets: { top: 82, bottom: 34 } });
  await page.tap('.lefts');
  const division = { ...book, width: 669, height: 951, axis: 'y' };
  await page.set({ insets: { division } });
  assert.ok((await boxOf(page, '.sheet')).bottom <= division.start);
  await page.shoot('tabletop', true);
  await page.set({ insets: { keyboard: 330, bottom: 0 } });
  assert.ok((await boxOf(page, '.sheet')).bottom <= division.start - 64);
  await page.tap('.sheet .ib');
  await page.tap(row('claude-code:home'));
  await shown(page);
  assert.ok((await boxOf(page, field)).bottom <= division.start - 64);
  await clear(page);
  finish(page);
}

runCheck('duo', async () => {
  await fold();
  await reading();
  await rail();
  await tabletop();
  return 'fold, reading, focus, draft, selection, search, back, safe edges, RTL, large type, tabletop';
});
