// Conversation checks through the real store, with a connection that can be lost or refuse a message.
import assert from 'node:assert/strict';
import { openPage, runCheck, speak, taken, waitFor } from './page.mjs';

const KEY = 'claude-code:home';
const input = '.composer textarea';
const count = (page, selector) => page.run((name) => document.querySelectorAll(name).length, selector);
const has = async (page, selector) => (await count(page, selector)) !== 0;
const value = (page) => page.run((name) => document.querySelector(name).value, input);
const compose = async (page, text) => {
  await page.run((name) => document.querySelector(name).focus(), input);
  await page.write(text);
};
const fresh = async (page, data) => {
  await page.run((key, patch) => {
    const { source } = window.scripted;
    source.tell({ t: 'conv', conv: { ...source.read(key), ...patch, asOf: Date.now() } });
  }, KEY, data);
  await page.settle();
};
const waitingFor = (page, selector) => waitFor(() => has(page, selector), selector);
const clear = async (page) => {
  assert.deepEqual((await page.inspect()).problems, []);
  assert.deepEqual(taken(), { foreign: [], complaints: [] });
};
async function start(page, from = 'link') {
  await page.load('phone-scripted', { kind: 'phone', language: 'zh-Hans', calm: true, from });
  await page.tap(`.row[data-key$="${KEY}"]`);
  await waitingFor(page, input);
}

async function heading(page) {
  await start(page);
  async function update(title, name) {
    await page.run((key, title, name) => {
      const { source } = window.scripted;
      source.tell({ t: 'item', item: {
        ...source.read(key).item, title, via: undefined,
        place: name ? { kind: 'person', id: 'assistant', name } : { kind: 'none' },
      } });
    }, KEY, title, name);
    await page.settle();
    return page.run(() => document.querySelector('.ttl p')?.textContent);
  }
  const product = await update('菜单', '');
  assert.ok(product);
  assert.equal(await update(product, product), undefined, 'an assistant named after its product needs no repeated subtitle');
  assert.equal(await update('菜单', product), product);
  assert.equal(await update('菜单', '菜单'), product);
  assert.equal(await update('菜单', '工作室'), '工作室 · ' + product);
  await page.run((key, title) => {
    const { source } = window.scripted;
    source.tell({ t: 'item', item: {
      ...source.read(key).item, main: true, title, pinned: true, via: undefined,
      place: { kind: 'person', id: 'assistant', name: title },
    } });
  }, KEY, product);
  await page.tap('[data-back]');
  const label = `.row[data-key$="${KEY}"] .where`;
  await waitingFor(page, label);
  assert.equal(await page.run(name => document.querySelector(name).textContent, label), '置顶', 'the pin survives deduplication');
  await clear(page);
}

async function sending(page) {
  await start(page, 'connection');
  await page.shoot('conversation', true);
  await clear(page);
  await compose(page, 'A short answer');
  await page.run((name) => {
    document.querySelector(name).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, bubbles: true }));
  }, input);
  assert.equal(await value(page), 'A short answer', 'Return in a composition is not send');
  await page.keys('Enter');
  await waitingFor(page, '.doing');
  assert.equal(await value(page), '');
  assert.equal(await page.run(() => window.scripted.source.asked.filter((one) => one.startsWith('send ')).length), 1);
  await page.tap('.stopTurn');
  assert.equal(await has(page, '.stopTurn'), false);
  await compose(page, 'Keep while away');
  await page.run(() => window.scripted.source.fall());
  await page.settle();
  assert.equal(await page.run(() => document.querySelector('.sendMessage').disabled), true);
  await page.keys('Enter');
  assert.equal(await value(page), 'Keep while away');
  await page.run(() => window.scripted.source.rise());
  await page.settle();
  assert.equal(await value(page), 'Keep while away');
  await clear(page);
  await page.run(() => window.scripted.source.fall('paused'));
  await page.settle();
  assert.equal(await value(page), 'Keep while away', 'saved history still has an editor for the offline draft');
}

async function checkChoices(page, title) {
  const choices = await page.run(() => [...document.querySelectorAll('[data-pick]')].map((button) => {
    const { color, backgroundColor, fontWeight } = getComputedStyle(button);
    return {
      title: button.closest('[role=group]')?.getAttribute('aria-label'),
      color, backgroundColor, fontWeight, width: button.offsetWidth, height: button.offsetHeight,
    };
  }));
  assert.ok(choices.length > 1);
  assert.equal(choices[0].title, title);
  assert.ok(choices[0].height >= 44);
  for (const choice of choices) assert.deepEqual(choice, choices[0]);
}

async function approvalMotion() {
  const page = await openPage({ width: 1180, height: 780 });
  await page.load('web-scripted', { kind: 'desktop', language: 'zh-Hans', scheme: 'dark' });
  await page.tap(`.row[data-key$="${KEY}"]`);
  await waitingFor(page, input);
  const turn = { id: 'menu', me: { text: '帮我核对一下今天的菜单。' }, reply: [] };
  const live = { runId: 'menu', steps: 0, startedAt: Date.now() - 65_000, text: '', said: [] };
  const approval = { type: 'approval', id: 'menu', kind: 'command', title: '可以查看菜单吗？',
    detail: 'cat menu.txt', where: '/project', picks: ['deny', 'once'] };
  const request = { asks: [approval], route: { how: 'no', why: { say: 'route.answerFirst' } } };
  await fresh(page, { turns: [turn], live });
  const animation = () => page.run(() => getComputedStyle(document.querySelector('.doing .eyes')).animationName);
  assert.notEqual(await animation(), 'none');
  await page.shoot('review-1-working', true);
  await page.tell({ t: 'asks', key: KEY, ...request });
  assert.equal(await count(page, '.conv .doing, .conv .arc, .conv .receipt'), 0);
  await checkChoices(page, approval.title);
  await page.shoot('review-2-approval', true);
  await page.tell({ t: 'asks', key: KEY, ...request, asks: [{ ...approval, viewOnly: true }] });
  assert.equal(await count(page, '.askCard button, .askCard textarea'), 0);
  assert.ok(await page.run(() => document.querySelector('.askCard').innerText.includes('请回到原设备处理')));
  assert.ok(await page.run(() => !document.querySelector('.conv').innerText.includes('先回答上面的问题')));
  await page.shoot('review-2-viewer', true);
  await page.tell({ t: 'asks', key: KEY, ...request });
  await checkChoices(page, approval.title);
  await page.tell({ t: 'live', key: KEY, live: { ...live, said: ['核对目录。'], text: '找到了今天的菜单。' } });
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.them .words')].map((one) => one.textContent)),
    ['核对目录。', '找到了今天的菜单。']);
  assert.equal(await count(page, '.conv .doing, .conv .receipt'), 0);
  const work = { receipt: { did: [{ kind: 'read', n: 1 }], steps: 1, failed: 0 },
    entries: [{ steps: [{ kind: 'read', title: '查看了目录' }] }] };
  await fresh(page, { turns: [{ ...turn, work }], live: { ...live, steps: 1, text: '找到了今天的菜单。' }, ...request });
  assert.equal(await count(page, '.conv .doing, .conv .arc'), 0);
  assert.equal(await count(page, '.conv .receipt'), 1);
  assert.match(await page.run(() => document.querySelector('.receipt').textContent), /工作记录 · 1 步 · 已用 \d+:\d{2}/);
  await page.shoot('review-3-record', true);
  await page.tap('.receipt');
  assert.equal(await count(page, '.sheet .doing'), 0);
  assert.equal(await count(page, '.sheet .recordStep'), 1);
  await page.keys('Escape');
  await page.tell({ t: 'asks', key: KEY, asks: [], route: { how: 'steer' } });
  assert.notEqual(await animation(), 'none');
  await page.shoot('review-4-resume', true);
  await page.set({ calm: true, textScale: 1.8 });
  assert.equal(await animation(), 'none');
  await page.resize(352);
  await speak(page, 'ar');
  await page.tell({ t: 'asks', key: KEY, ...request });
  assert.equal(await count(page, '.conv .doing'), 0);
  await checkChoices(page, approval.title);
  await page.shoot('review-5-narrow-ar', true);
  await clear(page);
  page.close();
}

async function decisions(page) {
  await start(page);
  await page.run(() => {
    const { source } = window.scripted;
    const { ask } = source;
    window.commands = [];
    source.ask = async (name, params) => {
      window.commands.push({ name, ...params });
      if (['answer', 'forget', 'release'].includes(name)) return {};
      if (name === 'unqueue') return { text: 'To edit' };
      if (name === 'send') return { to: 'sent' };
      return ask(name, params);
    };
  });
  const called = (name) => page.run((wanted) => window.commands.filter((one) => one.name === wanted), name);
  const approval = {
    type: 'approval', id: 'allow-1', kind: 'command', title: 'Check the menu?', detail: 'cat menu.txt',
    where: '/project', picks: ['deny', 'once'],
  };
  await fresh(page, { asks: [approval] });
  assert.equal(await count(page, '[data-pick]'), 2);
  assert.equal(await has(page, '[data-pick=always]'), false);
  assert.ok(await page.run(() => document.querySelector('.askCard').innerText.includes('Studio')));
  await page.tap('[data-pick=once]');
  await page.tap('[data-pick=once]');
  assert.deepEqual((await called('answer')).map(({ id, pick }) => [id, pick]), [['allow-1', 'once']]);
  await fresh(page, { asks: [{ ...approval, id: 'allow-2', picks: ['always', 'deny', 'once'] }] });
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('[data-pick]')].map((one) => one.dataset.pick)), ['once', 'always', 'deny']);
  await checkChoices(page, approval.title);
  await page.shoot('approval', true);
  await page.tap('[data-pick=always]');
  await fresh(page, { asks: [{ ...approval, id: 'allow-3', until: Date.now() - 1 }] });
  await waitFor(async () => !await has(page, '[data-pick]'), 'expiry');
  const question = {
    type: 'question', id: 'menu',
    fields: [{ id: 'kind', title: 'Choose one', kind: 'choice', options: [{ id: 'c1', label: 'Coffee' }], custom: true }],
  };
  const live = { runId: 'question', text: '', steps: 0, startedAt: Date.now(), said: [] };
  await fresh(page, { live, asks: [{ ...question, viewOnly: true }] });
  assert.equal(await count(page, '.askCard button, .askCard textarea'), 0);
  await fresh(page, { live, asks: [question] });
  assert.equal(await count(page, '.conv .doing, .conv .receipt'), 0);
  await page.tap('.answerOption');
  await page.tap('.answerButtons .primary');
  assert.deepEqual((await called('answer')).at(-1).answers, { kind: ['c1'] });
  const route = { how: 'handover', app: 'ChatGPT', cost: 'quit', agreed: true };
  await fresh(page, { route: { ...route, cost: 'release' } });
  assert.equal(await has(page, input), false, 'this page never takes a conversation away from its holder');
  await fresh(page, { route });
  await compose(page, 'Continue');
  await page.tap('.sendMessage');
  await waitingFor(page, '.sheet');
  await page.shoot('quit', true);
  assert.equal((await called('send')).length, 0);
  await page.keys('Escape');
  assert.equal(await value(page), 'Continue');
  await page.tap('.sendMessage');
  await page.tap('.sheet .wideBtn');
  assert.deepEqual((await called('send')).map(({ agree }) => agree), ['quit']);
  await compose(page, 'Next');
  await page.tap('.sendMessage');
  assert.equal((await called('send')).length, 1, 'previous agreement does not count');
  await page.keys('Escape');

  const queued = [
    { nonce: 'q', at: 2, text: 'To edit', state: 'waiting' },
    { nonce: 'h', at: 3, text: 'Other', state: 'held' },
  ];
  await fresh(page, { route: { how: 'steer' }, queued });
  await page.tap('[data-state=waiting] .pill');
  assert.deepEqual((await called('unqueue')).map(({ nonce }) => nonce), ['q']);
  assert.equal(await value(page), 'To edit\n\nNext');
  await page.tap('.composeLine textarea + button');
  assert.equal((await called('send')).at(-1).as, 'wait');
  await waitingFor(page, '.sheet .wideBtn');
  assert.equal((await called('release')).length, 0, 'a fresh send releases nothing');
  await page.tap('.sheet .wideBtn');
  assert.deepEqual((await called('release')).map(({ nonce }) => nonce), ['h']);
  await fresh(page, { unsure: [{ nonce: 'u', text: 'Uncertain', at: 4, received: true }] });
  await page.tap('[data-state=unsure] .pill');
  assert.deepEqual((await called('forget')).map(({ nonce }) => nonce), ['u']);
  assert.notEqual((await called('send')).at(-1).nonce, 'u');
  assert.equal((await called('send')).at(-1).text, 'Uncertain');
  assert.deepEqual(await page.run(() => window.commands.slice(-2).map(({ name }) => name)), ['forget', 'send']);
  await clear(page);
}

async function reading(page) {
  await start(page);
  const scroll = (y) => page.run((top) => { document.querySelector('.scroll').scrollTop = top; }, y).then(page.settle);
  const where = (id) => page.run((turn) => document.querySelector(`[data-turn="${turn}"] .bubble`)?.getBoundingClientRect().top, id);
  const end = () => page.run(() => {
    const el = document.querySelector('.scroll');
    return Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight) <= 1;
  });
  assert.ok(await end());
  await scroll(0);
  const before = await where('home/0');
  await page.tap('.earlier');
  assert.ok(Math.abs(await where('home/0') - before) <= 1, 'loading earlier turns should preserve the visible line');
  assert.equal(await count(page, '.turn'), 6);
  await scroll(1e6);
  const ms = await page.run(async (key) => {
    const { source } = window.scripted;
    const turns = Array.from({ length: 600 }, (_, index) => ({
      id: `t/${index}`,
      me: { at: Date.now(), text: index === 2 ? 'needle' : `Question ${index}` },
      reply: [{ id: 'a', text: `**Answer ${index}** · ${'go '.repeat(index % 8)}` }],
    }));
    const start = performance.now();
    source.tell({ t: 'conv', conv: { ...source.read(key), turns, asOf: Date.now() } });
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return Math.round(performance.now() - start);
  }, KEY);
  assert.ok(ms < 300, `opening took ${ms} ms`);
  assert.ok(await end());
  assert.ok((await count(page, '.turn')) < 80);
  const drift = await page.run(async () => {
    const list = document.querySelector('.scroll');
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const top = list.getBoundingClientRect().top;
    let worst = 0;
    for (let i = 0; i < 200 && list.scrollTop > 0; i++) {
      list.scrollTop -= list.clientHeight;
      const label = [...list.querySelectorAll('.bubble')].find((el) => el.getBoundingClientRect().top >= top);
      const y = label.getBoundingClientRect().top;
      await frame();
      await frame();
      worst = Math.max(worst, Math.abs(y - label.getBoundingClientRect().top));
    }
    return { worst, first: list.scrollTop };
  });
  assert.equal(drift.first, 0);
  assert.ok(drift.worst <= 1, `a line moved by ${drift.worst} px`);
  const top = await where('t/0');
  await page.tap('.earlier');
  assert.ok(Math.abs(await where('t/0') - top) <= 1, 'an uneven prepend kept its first turn');
  await scroll(30000);
  const position = () => page.run(() => {
    const list = document.querySelector('.scroll').getBoundingClientRect();
    const label = [...document.querySelectorAll('.bubble')].find((one) => one.getBoundingClientRect().top > list.top);
    return { id: label.closest('.turn').dataset.turn, y: label.getBoundingClientRect().top };
  });
  const held = await position();
  await page.tell({ t: 'live', key: KEY, live: { runId: 'run', text: 'words '.repeat(400), steps: 2, startedAt: Date.now(), said: [] } });
  await page.set({ insets: { keyboard: 300 } });
  assert.ok(Math.abs(held.y - await where(held.id)) <= 1, 'live text and a keyboard moved the reader');
  await page.set({ insets: { keyboard: 0 } });
  // Changing panes keeps the same reader, editor and selected text, including with the keyboard visible.
  await compose(page, 'Keep the selected part');
  await page.run(() => {
    window.editor = document.querySelector('.composer textarea');
    window.editor.setSelectionRange(5, 8);
  });
  await page.set({ insets: { keyboard: 240 } });
  const near = await position();
  for (const width of [1080, 390]) {
    await page.resize(width);
    assert.deepEqual(await page.run(() => {
      const field = document.querySelector('.composer textarea');
      return [field === window.editor, field === document.activeElement, field.value.slice(field.selectionStart, field.selectionEnd)];
    }), [true, true, 'the']);
    const y = await where(near.id);
    assert.ok(y >= -100 && y < 480, `the same part of the conversation stays visible (${y})`);
  }
  await page.set({ insets: { keyboard: 0 } });
  await page.keys('Meta+f');
  await waitingFor(page, '.finder');
  await page.write('needle');
  await waitingFor(page, '.finder [data-result] mark');
  await page.tap('.finder [data-result]');
  assert.ok((await where('t/2')) < 250);
  assert.equal(await page.run(() => [...CSS.highlights.get('found-in-turn')][0].toString()), 'needle');
  await page.run(() => {
    const texts = [...document.querySelectorAll('.turnGroup .bubble')].filter((el) => el.closest('.turn').dataset.turn.startsWith('t/'));
    const selection = getSelection();
    selection.setBaseAndExtent(texts[2].firstChild, 0, texts[7].firstChild, 3);
  });
  await scroll(45000);
  assert.ok(await page.run(() => getSelection().toString().includes('needle')), 'selection across groups still exists');
  await page.run(() => getSelection().removeAllRanges());
  await page.tap('.latest .ib');
  await waitFor(end, 'return to latest');
  assert.ok((await count(page, '.turn')) < 80);
  await clear(page);
  return ms;
}

async function words(page) {
  await start(page);
  const body = [
    '# تقرير', 'هذا هو **الملخص**', '~~~js\nconst word = "hello";\n~~~',
    '| Name | Value |\n| --- | ---: |\n| One | 1 |',
    '[Menu](https://example.invalid/menu) [unsafe](javascript:alert) ![Poster](https://example.invalid/img) <script>alert(0)</script>',
  ].join('\n\n');
  const work = {
    receipt: { did: [{ kind: 'read', n: 1 }], steps: 1, failed: 0, ms: 3_000 },
    entries: [{ steps: [{ kind: 'read', title: 'Read menu.txt', detail: 'Line one\nLine two', child: 'codex:route' }] }],
  };
  const turn = { id: 'report', me: { text: 'Recap' }, reply: [{ id: 'r', text: body }], work };
  await fresh(page, { turns: [turn] });
  await speak(page, 'ar');
  await page.set({ scheme: 'dark' });
  assert.equal(await count(page, '.words img, .words script'), 0);
  assert.deepEqual(await page.run(() => [...document.querySelectorAll('.words [role=link]')].map((one) => one.title)),
    ['https://example.invalid/menu', 'https://example.invalid/img'], 'an external picture is a link, not a request');
  assert.equal(await count(page, '.words table tr'), 2);
  assert.equal(await page.run(() => getComputedStyle(document.querySelector('.words pre')).direction), 'ltr');
  await page.shoot('words-ar', true);
  await page.tap('.words [role=link]');
  await page.tap('.codeTop button');
  const heard = await page.run(() => window.scripted.host.heard.filter(({ t }) => ['copy', 'open'].includes(t)));
  assert.deepEqual(heard, [{ t: 'open', url: 'https://example.invalid/menu' }, { t: 'copy', text: 'const word = "hello";' }]);
  await page.tap('.receipt');
  await page.tap('.recordStep button');
  assert.equal(await count(page, '.recordStep pre'), 1);
  await page.tap('.recordStep .pill');
  assert.equal(await count(page, '.sheet'), 2);
  assert.equal(await count(page, '.sheet textarea'), 0);
  await page.keys('Escape', 'Escape');
  assert.equal(await count(page, '.sheet'), 0);
  await clear(page);
  await fresh(page, { turns: [turn, { ...turn, id: 'public', work: undefined, reply: [{ id: 'r', text: 'End' }] }] });
  await page.set({ access: { rules: [{ source: 'desk', level: 'preview' }] } });
  assert.equal(await count(page, '.receipt, .words table, .composer'), 0);
  assert.equal(await count(page, '.words, .bubble'), 2, 'only two messages are shown after the plan changes');
  await page.set({ access: { rules: [] } });
  assert.equal(await count(page, '.words, .bubble, .composer'), 0, 'locked chats never show cached content');
  await clear(page);
}

runCheck('conversation', async () => {
  const page = await openPage({ width: 390, touch: true });
  await heading(page);
  await sending(page);
  await decisions(page);
  const ms = await reading(page);
  await words(page);
  page.close();
  await approvalMotion();
  return `editing, routing, approvals, delivery, recovery, Markdown and a 600-turn conversation (${ms} ms)`;
});
