import { runCheck, waitFor } from './page.mjs';
import { choose, finish, has, row, same, shown, start } from './steps.mjs';

const wait = (page, selector) => waitFor(() => has(page, selector), selector).then(page.settle);
const first = '.turn[data-turn="opening"]';
const chapter = '[data-chapter="1"]';
const open = async (page, name) => {
  await page.tap('[data-commands]');
  await wait(page, '.menu');
  await choose(page, '.menu button', name);
};
const target = async (page) => {
  await wait(page, first);
  const distance = await page.run(() => {
    const headings = document.querySelectorAll('[data-turn=opening] .words > h3');
    return Math.round(headings[1].getBoundingClientRect().top - document.querySelector('.scroll').getBoundingClientRect().top);
  });
  same(Math.abs(distance - 32) < 5, true, 'the second top-level heading, not the quotation or the code');
  same(await page.run(() => document.querySelector('.composer textarea').value), '这句还不发');
};

async function prepare(wide) {
  const page = await start({ language: 'zh-Hans', can: { save: true } }, { touch: !wide, width: wide ? 1180 : 390 });
  await page.tap(row('claude-code:home'));
  await shown(page);
  await page.run(() => {
    const { source, host } = window.scripted;
    const key = 'claude-code:home';
    const text = ['## 营业时间', '周五到周六延长营业。'.repeat(42), '~~~txt\n## 不应列出代码\n~~~',
      '> ## 不应列出引用', '## 周日菜单', '保留热饮和三明治。'.repeat(45)].join('\n\n');
    const turns = [{
      id: 'opening', me: { text: '帮我安排周末的菜单' }, reply: [{ id: 'answer', text }],
    }, ...Array.from({ length: 90 }, (_, i) => ({
      id: 'q' + i, me: { text: '问题 ' + i }, reply: [{ id: 'a' + i, text: '回复 ' + i }],
    }))];
    const conv = { ...source.read(key), turns, asOf: Date.now() };
    source.tell({ t: 'conv', conv });
    const { ask } = source;
    window.pages = [];
    window.blocked = '';
    source.ask = async (name, data) => {
      if (name !== 'conv' || data.key !== key) return ask(name, data);
      window.pages.push(data.cursor ?? 'current');
      if (window.blocked === 'running') return { ...conv, live: { runId: 'one' } };
      if (window.blocked === 'incomplete') return { ...conv, turns: [{ id: 'missing', note: { say: 'error.incomplete' }, reply: [] }] };
      if (window.blocked === 'hold') await new Promise((done) => { window.resume = done; });
      return data.cursor ? { ...conv, cursor: undefined, turns: [{ id: 'earlier', me: { text: '先确认菜单' }, reply: [] }] } : { ...conv, cursor: 'older' };
    };
    const { ask: answer } = host;
    window.files = [];
    host.ask = async (m) => {
      if (m.t !== 'file') return answer(m);
      window.files.push({ name: m.name, type: m.mime, text: new TextDecoder().decode(Uint8Array.from(atob(m.data), c => c.charCodeAt(0))) });
      return true;
    };
    const files = new Map();
    const makeURL = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
      const url = makeURL(blob);
      files.set(url, blob);
      return url;
    };
    HTMLAnchorElement.prototype.click = async function () {
      if (!this.download) throw new Error('unexpected navigation');
      const blob = files.get(this.href);
      window.files.push({ name: this.download, type: blob.type, text: await blob.text() });
    };
  });
  await page.run(() => document.querySelector('.composer textarea').focus());
  await page.write('这句还不发');
  return page;
}

async function phone() {
  const page = await prepare(false);
  await open(page, '对话目录');
  await wait(page, chapter);
  same(await page.run(() => document.querySelectorAll('[data-chapter]').length), 80);
  same(await page.run(() => document.querySelector('[data-chapter="1"]').innerText), '周日菜单');
  await page.shoot('outline', true);
  await page.tap(chapter);
  await target(page);
  same(await page.run(() => window.pages), []);
  await open(page, '导出会话');
  await page.shoot('export', true);
  await page.tap('[data-export=json]');
  await waitFor(() => page.run(() => window.files.length === 1 || !!document.querySelector('.choices [role=alert]')), 'one complete transfer');
  same(await page.run(() => document.querySelector('.choices [role=alert]')?.innerText), undefined);
  same(await page.run(() => window.pages), ['current', 'older', 'current']);
  same(await page.run(() => {
    const { text, type, name } = window.files[0];
    const { messages } = JSON.parse(text);
    return [type, name.endsWith('.json'), messages[0].text, messages.at(-1).text, text.includes('这句还不发')];
  }), ['application/json', true, '先确认菜单', '回复 89', false]);
  await page.settle();
  await open(page, '导出会话');
  for (const reason of ['running', 'incomplete']) {
    await page.run((why) => { window.blocked = why; }, reason);
    await page.tap('[data-export=json]');
    await wait(page, '.choices [role=alert]');
    same(await page.run(() => window.files.length), 1);
  }
  await page.run(() => { window.blocked = 'hold'; });
  await page.tap('[data-export=json]');
  await wait(page, '[data-export=json]:disabled');
  await page.keys('Escape');
  await page.settle();
  await page.run(() => { window.scripted.source.fall(); window.resume(); });
  await page.settle();
  same(await page.run(() => window.files.length), 1);
  await open(page, '对话目录');
  await wait(page, chapter);
  await page.tap(chapter);
  await target(page);
  same((await page.inspect()).problems, []);
  finish(page);
}

async function desktop() {
  const page = await prepare(true);
  await open(page, '对话目录');
  await wait(page, '.outlinePanel');
  await page.tap(chapter);
  await target(page);
  await page.shoot('outline-wide', true);
  same((await page.inspect()).problems, []);
  await page.tap('.outlinePanel .ib');
  await open(page, '导出会话');
  await page.tap('[data-export=markdown]');
  await waitFor(() => page.run(() => window.files.length === 1), 'one local download');
  same(await page.run(() => {
    const { text, type, name } = window.files[0];
    return [type, name.endsWith('.md'), text.includes('先确认菜单'), text.includes('## 周日菜单')];
  }), ['text/markdown', true, true, true]);
  finish(page);
}

runCheck('reading', async () => {
  await phone();
  await desktop();
  return 'navigate chapters on a phone, offline and in two panes, export stable pages as JSON and Markdown only';
});
