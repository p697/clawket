// Opt-in browser UI regression. Two offline Agent fixtures with the same
// host, backend and session key use loopback unless --production is explicit.
// No codes are printed, photographed or written to the system clipboard.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, realpathSync, rmSync } = require('node:fs');
const { homedir, tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

async function start() {
  const { fixtureModule, localWorker } = await import('./web-smoke.mjs');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ck-web-render-')));
  let worker;
  try {
    const { webOrigin } = await fixtureModule(dir);
    const live = process.argv.slice(2).includes('--production');
    if (!live) worker = await localWorker();
    const executable = process.env.CLAWKET_TEST_ELECTRON || require('electron');
    const child = spawn(
      executable,
      ['--disable-gpu', '--renderer-process-limit=1', '--user-data-dir=' + join(dir, 'profile'), __filename],
      {
        timeout: live ? 90000 : 55000,
        cwd: dir,
        stdio: 'inherit',
        env: {
          HOME: dir,
          USERPROFILE: dir,
          PATH: dir,
          TMPDIR: dir,
          TEMP: dir,
          TMP: dir,
          XDG_CONFIG_HOME: dir,
          SYSTEMROOT: process.env.SYSTEMROOT,
          DISPLAY: process.env.DISPLAY,
          XAUTHORITY: process.env.XAUTHORITY,
          CLAWKET_TEST_PROFILE: dir,
          CLAWKET_TEST_WEB: live ? webOrigin : worker.origin,
          CLAWKET_TEST_SITE: live ? 'production' : 'local',
        },
      },
    );
    const [code] = await once(child, 'close');
    assert.equal(code, 0, 'web renderer did not finish');
  } finally {
    await worker?.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function test() {
  const { app, BrowserWindow, session } = require('electron');
  const { CLAWKET_TEST_PROFILE: dir, CLAWKET_TEST_WEB: origin } = process.env;
  assert.equal(realpathSync(homedir()), dir);
  assert.equal(process.cwd(), dir);
  assert.equal(process.env.PATH, dir);
  assert.equal(app.getPath('userData'), join(dir, 'profile'));
  const { Chat, identity, webOrigin } = require(join(dir, 'web-fixture.cjs'));
  const live = process.env.CLAWKET_TEST_SITE === 'production';
  if (live) assert.equal(origin, webOrigin);
  else assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const base = { id: 'codex', key: 'one' };
  function machine(name) {
    const messages = [{ role: 'assistant', text: name, id: 'start' }];
    const sent = [];
    let canContinue = true;
    const chat = new Chat(
      {
        inventory: async () => [
          { id: base.id, backend: base.id, label: 'Codex', connected: true, installed: true },
        ],
        async call(id, method, params) {
          assert.equal(id, base.id);
          if (method === 'sessions.list')
            return [{ key: base.key, title: name, source: 'bridge', canContinue }];
          if (method === 'projects.list') return [{ id: 'studio', name: 'Studio', available: true }];
          if (method === 'chat.history') return { key: base.key, messages };
          if (method === 'chat.send') {
            assert.equal(params.sessionKey, base.key);
            sent.push(params.text);
            messages.push({
              id: 'sent',
              role: 'user',
              text: params.text,
              idempotencyKey: params.idempotencyKey,
            });
            messages.push({ id: 'reply', role: 'assistant', text: name + ' replied' });
            return { runId: 'test' };
          }
          return [];
        },
      },
      { vault: { read: () => [], save() {} }, socket: live ? undefined : (path) => new WebSocket(origin.replace('http:', 'ws:') + path) },
    );
    const owner = (op, data) => chat.handle(chat.access.owner, { op, ...data }, 'local');
    return {
      chat,
      sent,
      longReply() {
        messages.push({
          id: 'market',
          role: 'assistant',
          text: 'Morning shift.\n\n'.repeat(22) + 'North gate\n\n' + 'Afternoon shift.\n\n'.repeat(22),
        });
      },
      setWritable(value) {
        canContinue = value;
        chat.invalidate();
      },
      authorize: (ticket) =>
        !live && name === 'West' ? owner('webComputer', {write:true,ticket}) : owner('webAllow', { ...base, scope: identity(base), connections: 0, write: true, ticket }),
      readOnly: (ticket) => owner('webComputer', { ticket, write: false }),
      revoke: (grant) => owner('revoke', { grant }),
    };
  }
  await app.whenReady();
  app.dock?.hide();
  const browser = session.fromPartition('web-test');
  browser.setPermissionCheckHandler(() => false);
  browser.setPermissionRequestHandler((_wc, _perm, respond) => respond(false));
  browser.webRequest.onBeforeRequest((req, respond) => {
    const url = new URL(req.url);
    respond({ cancel: url.origin.replace(/^ws/, 'http') !== origin || url.pathname === '/api' });
  });
  const win = new BrowserWindow({
    width: 1160,
    height: 760,
    show: false,
    webPreferences: {
      session: browser,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  const js = (script) => win.webContents.executeJavaScript(script);
  const until = async (check, step) => {
    const end = Date.now() + 12000;
    while (!(await check())) {
      if (Date.now() > end) throw Error('timed out at ' + step);
      await wait(50);
    }
  };
  const see = (expr, step) => until(() => js('Boolean(' + expr + ')'), step);
  const click = async (selector, index = 0) => {
    const item = 'visible(' + JSON.stringify(selector) + ')[' + index + ']';
    await see(item + ' && !' + item + '.disabled', selector);
    await js(item + '.click()');
  };
  const connect = async (host) => {
    await click('.pairing .primary');
    await see('one(".pairing input")?.readOnly', 'manual copy');
    assert.equal(await js(`(() => {
      const comparison = one('.pairing .compareCode');
      const text = comparison.querySelector('strong').textContent;
      return text.length === 6 && comparison.getAttribute('aria-label') === '仅供核对 ' + text.split('').join(' ')
        && comparison.querySelector('strong').getAttribute('aria-hidden') === 'true'
        && comparison.querySelector('[role="timer"]').getAttribute('aria-hidden') !== 'true';
    })()`), true, 'only the six comparison digits enter the spoken group label');
    const grant = await host.authorize(await js('one(".pairing input").value'));
    await see('one(".composer textarea") && one(".timeline article")', 'connected');
    return grant;
  };
  const left = machine('West'),
    right = machine('East');
  try {
    await win.loadURL(origin + '/');
    const init = () => js(
      [
        'window.visible=s=>Array.from(document.querySelectorAll(s)).filter(e=>e.getClientRects().length)',
        'window.one=s=>visible(s)[0]',
        'window.draft=text=>{const el=one(".composer textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,text);el.dispatchEvent(new Event("input",{bubbles:true}))}',
        'Object.defineProperty(navigator,"clipboard",{value:{writeText:async()=>{throw Error("denied")}}})',
        'true',
      ].join(';'),
    );
    await init();
    if (!live) {
      win.setContentSize(320, 568);
      await click('.connectModes button', 1);
      await see('one(".webQr img")?.naturalWidth', 'phone QR');
      await click('.pairing .secondary');
      await see(
        'one(".pairing input")?.readOnly && one(".pairing input").value.startsWith("CKW1-") && ' +
          'document.activeElement === one(".pairing input") && ' +
          'one(".pairing input").getBoundingClientRect().top >= 0 && ' +
          'one(".pairing .compareCode").getBoundingClientRect().bottom <= innerHeight',
        'show manual phone copy with the comparison digits',
      );
      // Only the fake clipboard sees this fixture. No code leaves the page.
      await js(`((visit, deny) => {
        navigator.clipboard.writeText = async value => {
          if (value !== visit) throw Error("different visit");
          navigator.clipboard.writeText = () => new Promise((_, reject) => {
            navigator.clipboard.writeText = deny;
            window.rejectCopy = () => reject(Error("late denial"));
          });
        };
      })(one(".pairing input").value, navigator.clipboard.writeText)`);
      await click('.pairing .secondary');
      await see('one(".pairing button").innerText.includes("手机端粘贴") && !one(".pairing input")', 'same phone');
      await click('.pairing .secondary');
      await see('window.rejectCopy', 'deferred browser permission');
      await click('.connectModes button');
      await js('window.rejectCopy(); delete window.rejectCopy');
      await see('one(".pairing .primary") && !one(".webQr")', 'switch back to computer');
      assert.equal(await js('!!one(".pairing input")'), false);
      win.setContentSize(1160, 760);
      console.log('PASS web phone QR, manual copy, same-device copy and late clipboard denial');
    }
    const grant = await connect(left);
    if (!live) {
      // Even one chat needs a way to create the next one. A browser
      // with explicit projects must not offer the desktop default scope.
      await click('.chatbar [aria-label="新对话"]');
      await see('one("dialog")?.innerText.includes("Studio")', 'explicit project choice');
      assert.equal(await js('one("dialog").innerText.includes("默认目录")'), false);
      await click('dialog header button');
      await see('!one("dialog")', 'back from new chat');
      await click('.deviceBrand button');
      await see('one(".webRemember button")?.textContent === "在此浏览器记住电脑"', 'remember computer');
      await click('.webRemember button');
      await see('one(".webRemember button")?.textContent.includes("忘记")', 'save browser key');
      await js('draft("keep this draft")');
      await click('.webRemember button');
      await see('one(".webRemember .actions")?.innerText.includes("确认忘记")', 'ask before clearing drafts');
      await click('.webRemember .actions button');
      await see('one(".webRemember button")?.textContent.startsWith("忘记电脑")', 'cancel forget');
      assert.equal(await js('one(".composer textarea").value'), 'keep this draft');
      await js(`
        const remove = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function(key) {
          if (this.name === 'keys' && key === 'primary') throw Error('denied');
          return remove.call(this, key);
        };
        true;
      `);
      await click('.webRemember button');
      await click('.webRemember .actions button', 1);
      await see('one(".webRemember [role=alert]") && one(".webRemember .actions")?.innerText.includes("确认忘记")', 'keep key after denied deletion');
      assert.equal(await js('one(".composer textarea").value'), 'keep this draft');
      await click('dialog header button');
      await click('header.browser > button');
      await see('one("dialog .actions") && one("dialog p").innerText.includes("草稿")', 'confirm before discarding the draft');
      await click('dialog .actions button');
      await see('!one("dialog") && one(".composer textarea")?.value==="keep this draft"', 'keep the draft on cancel');
      await click('header.browser > button');
      await click('dialog .actions button', 1);
      await see('!one(".timeline") && one(".online")?.innerText.includes("忘记电脑")', 'end preserves browser key');
      await click('.online .primary');
      await see('one(".composer textarea") && one(".timeline article")', 'explicit reconnect without a new code');
      await click('.deviceBrand button');
      await see('one("dialog .choice")?.innerText.includes("已记住")', 'identify restored computer');
      assert.equal(await js('one("dialog .choice").innerText.includes("核对数字")'), false);
      await click('dialog header button');
      await win.loadURL(origin + '/');
      await init();
      await see('one(".composer textarea") && one(".timeline article")', 'restore without new code');
      await win.loadURL(origin + '/');
      await init();
      await see('one(".composer textarea") && one(".timeline article")', 'reload rejoined computer');
      grant.id = left.chat.access.list().find(g => g.computer).id;
      console.log('PASS web browser key restored after reload');
    }
    await js('draft("west draft")');
    if (!live) {
      await click('.deviceBrand button');
      await click('dialog .secondary');
      await click('.returnDesk');
      await see('one(".composer textarea")?.value === "west draft"', 'cancel an invitation without losing the draft');
      await click('.findChat');
      await see('one(".chatFind input")', 'find in the current computer');
      await js(`
        window.findText = (term) => {
          const input = one('.chatFind input');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,term);
          input.dispatchEvent(new Event('input', {bubbles:true}));
        };
        window.findText('west');
      `);
      await see('one(".chatFind [role=status]")?.textContent==="1 / 1" && CSS.highlights.has("ck-current")', 'local word match');
      await js('one(".timeline article.reply [title=引用回复]").click()');
      await see('one(".quotePreview")?.textContent.includes("West")', 'quote in west draft');
      assert.equal(await js('one(".composer textarea").placeholder'), '补充问题…');
      assert.equal(await js(`!!one('.timeline [title="加入其他对话的草稿"]')`), false);
      assert.equal(await js('one(".composer textarea").value'), 'west draft');
      await js('draft("")');
      await see('one(".quotePreview") && one(".composer textarea")?.value === ""', 'quote without a comment');
      left.setWritable(false);
      await see('one(".composer")?.innerText.includes("草稿已保留")', 'preserve a quote while watching');
      assert.equal(await js('!!one(".composer textarea, .quotePreview, .composer .send")'), false);
      left.setWritable(true);
      await see('one(".quotePreview")?.textContent.includes("West") && one(".composer textarea")?.value === ""',
        'restore a quote without sending it');
      assert.deepEqual(left.sent, []);
      await js('draft("west draft")');
    }
    await click('.deviceBrand button');
    await click('dialog .secondary');
    if (!live) {
      // A coarse primary pointer can be a tablet in a wide viewport.
      await js(`
        window.realMedia = window.matchMedia;
        window.matchMedia = query => query === '(pointer: coarse)' ? { matches: true } : realMedia(query);
        true;
      `);
    }
    const additional = await connect(right);
    if (!live) await js('window.matchMedia = window.realMedia; true');
    if (!live) {
      await click('.deviceBrand button');
      await see('visible("dialog .choice").length === 2', 'both computers listed');
      assert.deepEqual(await js('visible("dialog .choice").map(b=>b.innerText.includes("有草稿"))'), [true, false]);
      assert.equal(await js('one("dialog").innerText.includes("west draft")'), false);
      assert.equal(await js('new Set(visible("dialog .choice bdi").map(b => b.textContent)).size'), 1);
      assert.equal(await js('visible("dialog .choice").every((b, i) => b.innerText.includes("#" + (i + 1)))'), true);
      assert.equal(await js('one("header.browser > small").innerText.includes("临时访问")'), true);
      assert.equal(await js('!!one(".webRemember")'), false);
      await click('dialog header button');
      await see('!one(".chatFind") && !CSS.highlights.has("ck-current")', 'inactive search highlights retired');
      await click('.findChat');
      await js('window.findText("west")');
      await see('one(".chatFind [role=status]")?.textContent==="无结果"', 'no matches from the other computer');
      await js('window.findText("east")');
      await see('one(".chatFind [role=status]")?.textContent==="1 / 1"', 'search within a single grant');
      await click('.chatFind [aria-label="结束查找"]');
      await see('!CSS.highlights.has("ck-current")', 'marks cleared');
    }
    assert.equal(await js('!!one(".chatbar [aria-label=新对话]")'), false);
    assert.equal(await js('one(".composer textarea").value'), '');
    assert.equal(await js('!!one(".quotePreview")'), false);
    await js('draft("east draft")');
    if (!live) {
      await see('one(".composer .send:enabled")', 'writable draft on a touch device');
      assert.equal(await js('one(".composer textarea").enterKeyHint'), 'enter');
      // dispatchEvent returns true when the browser can insert the newline or handle the IME.
      const enter = (init) => js(`
        one('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter', bubbles: true, cancelable: true, ...${JSON.stringify(init)}
        }))
      `);
      for (const event of [
        {}, { shiftKey: true }, { ctrlKey: true, isComposing: true }, { metaKey: true, keyCode: 229 },
      ]) assert.equal(await enter(event), true);
      for (const modifier of ['ctrlKey', 'metaKey'])
        assert.equal(await enter({ [modifier]: true, repeat: true }), false);
      assert.equal(await js('one(".composer textarea").value'), 'east draft');
      assert.deepEqual(right.sent, []);
      console.log('PASS web touch Return and text composition left the draft unsent');
    }
    for (const [i, name] of ['west', 'east'].entries()) {
      await click('.deviceBrand button');
      await click('dialog .choice', i);
      await see('one(".composer textarea")?.value==="' + name + ' draft"', 'restored ' + name);
      if (!live) assert.equal(await js('!!one(".quotePreview")'), name === 'west');
    }
    if (!live) {
      await click('.deviceBrand button');
      await click('dialog .wide');
      await see('one("dialog .actions") && one("dialog .actions").parentNode.innerText.includes("2 台电脑")', 'two computer drafts would be cleared');
      await click('dialog .actions button');
      await click('dialog header button');
      await see('!one("dialog") && one(".composer textarea")?.value==="east draft"', 'cancel ending both visits');
    }
    await left.revoke(grant.id);
    await see('document.querySelectorAll(".timeline").length===1', 'inactive room removed');
    assert.equal(await js('!!document.querySelector(".quotePreview")'), false);
    await click('.composer .send');
    await see('one(".timeline")?.innerText.includes("East replied")', 'new history after resuming');
    assert.deepEqual(left.sent, []);
    assert.deepEqual(right.sent, ['east draft']);
    assert.equal(left.chat.access.list().length, 0);
    console.log(
      'PASS web renderer: isolated drafts, hidden revocation, one send and fresh history after switching',
    );
    if (!live) {
      // An additional room remains additional after the primary is revoked,
      // even when a retry in that same room grants whole-computer access.
      await right.revoke(additional.id);
      await see('!one(".timeline") && one(".online .primary")', 'active revocation');
      await click('.online .primary');
      await click('.pairing .primary');
      await see('one(".pairing input")?.readOnly', 'retry with a fresh code');
      right.longReply();
      await right.readOnly(await js('one(".pairing input").value'));
      await see('one(".timeline article") && one("header.browser > small")?.innerText.includes("只读")', 'additional read-only computer');
      assert.equal(await js('!!one(".composer textarea, .chatbar [aria-label=新对话]")'), false);
      assert.equal(await js('one(".composer").innerText.includes("草稿已保留")'), false);
      await click('.findChat');
      await see('one(".chatFind input")', 'read-only search');
      await js('window.findText("North gate")');
      const visibleMatch = `(() => {
        const range = CSS.highlights.get('ck-current')?.values().next().value;
        if (range?.toString() !== 'North gate') return false;
        const line = range.getBoundingClientRect();
        const view = one('.timeline').getBoundingClientRect();
        return line.height > 0 && line.top >= view.top && line.bottom <= view.bottom;
      })()`;
      await see(visibleMatch, 'initial match in a long reply');
      win.setContentSize(800, 320);
      await see('innerHeight <= 340 && ' + visibleMatch, 'same match after changing window size');
      assert.equal(await js('one("header.browser > small").innerText.includes("只读")'), true);
      const afterLayout = () =>
        js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      await js('one(".timeline").scrollTop += 320');
      await see('!' + visibleMatch, 'read beyond the selected line');
      await afterLayout();
      win.setContentSize(800, 400);
      await see('innerHeight >= 380', 'expand reading space');
      await afterLayout();
      assert.equal(await js(visibleMatch), false, 'manual reading takes precedence over search');
      await click('.chatFind [aria-label="结束查找"]');
      win.setContentSize(1160, 760);
      await click('.deviceBrand button');
      await see('one("dialog .choice")?.innerText.includes("全部本地 Agent")', 'read-only scope');
      assert.equal(await js('!!one(".webRemember")'), false);
      assert.deepEqual(right.sent, ['east draft']);
      await click('dialog header button');
      await click('header.browser > button');
      await see('!one(".timeline") && !one("dialog") && one(".online")', 'single click ends an empty visit');
      console.log('PASS web renderer: saved primary, same names, read-only retry without promotion');
    }
  } finally {
    left.chat.trusted.close();
    left.chat.disconnected();
    right.chat.disconnected();
    win.destroy();
  }
}

if (process.versions.electron) {
  const { app } = require('electron');
  app.on('window-all-closed', () => {});
  test().then(
    () => app.exit(0),
    (e) => {
      console.error(
        String(e.message)
          .replace(/[A-Za-z0-9_-]{28,}/g, '[redacted]')
          .slice(0, 120),
      );
      app.exit(1);
    },
  );
} else {
  start().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
