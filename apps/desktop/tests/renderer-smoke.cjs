// Opt-in Electron check. Only the child with its own empty HOME/profile
// imports the built app. No production secrets, external Agents or screenshots.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, mkdirSync, realpathSync, rmSync } = require('node:fs');
const { homedir, tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

if (!process.versions.electron) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'clawket-renderer-')));
  try {
    const executable = process.env.CLAWKET_TEST_ELECTRON || require('electron');
    const result = spawnSync(
      executable,
      [
        '--disable-gpu',
        '--renderer-process-limit=1',
        ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
        '--user-data-dir=' + join(home, 'profile'),
        __filename,
      ],
      {
        cwd: home,
        timeout: 48000,
        killSignal: 'SIGKILL',
        stdio: 'inherit',
        env: {
          CLAWKET_TEST_PROFILE: home,
          HOME: home,
          USERPROFILE: home,
          TMPDIR: home,
          TEMP: home,
          TMP: home,
          XDG_CONFIG_HOME: home,
          PATH: home,
          SYSTEMROOT: process.env.SYSTEMROOT,
          DISPLAY: process.env.DISPLAY,
          XAUTHORITY: process.env.XAUTHORITY,
        },
      },
    );
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 4 });
  }
} else {
  const { app } = require('electron');
  const profile = process.env.CLAWKET_TEST_PROFILE;
  let server,
    ok = false;
  // The first quit request lets the host drain. Keep a timeout during
  // shutdown distinguishable from a renderer assertion or a hung host.
  app.on('before-quit', () => console.log('Desktop renderer: before-quit'));
  app.on('will-quit', () => {
    console.log('Desktop renderer: will-quit');
    if (!ok) process.exitCode = 1;
  });
  smoke()
    .then(() => {
      ok = true;
      console.log(
        'Desktop renderer: setup art, local demo, outline, connect, send, next draft, context reset, slow catalog, reconnect and reload verified',
      );
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(() => {
      for (const socket of server?.clients ?? []) socket.terminate();
      server?.close();
      if (ok) app.quit();
      else app.exit(1);
    });

  async function smoke() {
    assert(profile && profile === homedir() && profile === process.cwd() && process.env.PATH === profile);
    assert.equal(app.getPath('userData'), join(profile, 'profile'));
    // Even with an isolated HOME, the native vault probe can bring up the
    // operator's login keychain before the first window exists. This fixture
    // covers a first chat on a machine without a vault. No trust is persisted.
    const { safeStorage } = require('electron');
    Object.defineProperty(safeStorage, 'isEncryptionAvailable', { value: () => false });
    const { DatabaseSync } = require('node:sqlite');
    const { WebSocketServer } = require('ws');
    const key = 'agent:main:main';
    const second = { key: 'agent:main:budget', title: 'Budget plan' };
    const folder = join(profile, '.openclaw/agents/main/agent');
    mkdirSync(folder, { recursive: true });
    const db = new DatabaseSync(join(folder, 'openclaw-agent.sqlite'));
    db.exec(
      'CREATE TABLE session_nodes(session_key,current_session_id,archived_at);' +
        'CREATE TABLE transcript_event_identities(session_id,seq,event_id,event_type);' +
        'CREATE TABLE session_transcript_active_events(session_id,event_seq,active_position,message_position);' +
        "INSERT INTO session_nodes VALUES ('agent:main:main','test',NULL);" +
        "INSERT INTO transcript_event_identities VALUES ('test',1,'old','message'),('test',2,'gap','message'),('test',3,'cut','reset');" +
        "INSERT INTO session_transcript_active_events VALUES ('test',1,1,1),('test',2,2,2),('test',3,3,NULL);",
    );
    db.close();
    const old = {
      role: 'assistant',
      content:
        '## First\n\nolder message\n\n~~~\n# From code\n~~~\n\n> # Quoted\n\n### Next\n\nLast **paragraph**',
      __openclaw: { id: 'old' },
    };
    const gap = { role: 'assistant', content: 'before reset', __openclaw: { id: 'gap' } };
    const cut = { role: 'system', content: 'Reset', __openclaw: { id: 'cut', kind: 'reset' } };
    let messages = [old],
      sessionId = 'test',
      sends = 0,
      unconfirmed,
      updatedAt,
      mainAttention,
      holdHistory = false,
      slow = false;
    const pendingHistory = [];
    server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    server.on('connection', (socket) => {
      socket.send(
        JSON.stringify({
          type: 'event',
          event: 'connect.challenge',
          payload: { ts: Date.now(), nonce: 'local' },
        }),
      );
      socket.on('message', async (raw) => {
        const { id, method, params } = JSON.parse(raw);
        let payload = {};
        if (method === 'connect') payload = { type: 'hello-ok' };
        if (method === 'agents.list') payload = { defaultId: 'main' };
        if (method === 'sessions.list') {
          if (slow) {
            slow = false;
            await wait(4900);
          }
          payload = { sessions: [{ key, updatedAt, attention: mainAttention }, second] };
          // A same-name chat outside the pending list still counts for the inbox ordinal.
          if (mainAttention) payload.sessions.push({ key: 'agent:main:archive', title: second.title });
        }
        if (method === 'chat.history' && params.sessionKey === second.key) {
          payload = { sessionId: 'budget', key: second.key, hasMore: false, messages: [] };
        } else if (method === 'chat.history') {
          assert.equal(params.sessionKey, key);
          if (params.messageId) assert.equal(params.messageId, 'gap');
          payload = {
            sessionId,
            key,
            hasMore: false,
            messages: params.messageId ? [old, gap] : messages.slice(),
          };
          if (holdHistory && !params.messageId)
            await new Promise((resume) => pendingHistory.push(resume));
        }
        if (method === 'chat.send' && params.message === 'check me') {
          sends++;
          assert.equal(params.sessionKey, key);
          assert.equal(params.deliver, false);
          unconfirmed = params.idempotencyKey;
          // The Gateway answers without a run id. No history proof yet.
        } else if (method === 'chat.send') {
          sends++;
          assert.equal(params.sessionKey, key);
          assert.equal(params.deliver, false);
          await wait(550);
          messages = [
            cut,
            {
              role: 'user',
              content: params.message,
              idempotencyKey: params.idempotencyKey + ':user',
              __openclaw: { id: 'new' },
            },
            {
              role: 'toolResult', toolCallId: 'read-1', toolName: 'read', content: 'ok',
              isError: false, __openclaw: { id: 'tool' },
            },
            {
              role: 'assistant',
              content: [
                'reply',
                '',
                '| Area | Guests invited | Confirmed guests | Guests undecided |',
                '| --- | --- | --- | --- |',
                '| East | 175 | 155 | 20 |',
                '',
                '~~~ts',
                'const people = guests.filter(guest => guest.confirmed);',
                '~~~',
              ].join('\n'),
              __openclaw: { id: 'reply' },
            },
          ];
          payload = { runId: 'test' };
        }
        if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'res', id, ok: true, payload }));
      });
    });
    await once(server, 'listening');
    process.env.OPENCLAW_GATEWAY_PORT = String(server.address().port);
    process.env.OPENCLAW_GATEWAY_TOKEN = 'isolated';
    const started = once(app, 'browser-window-created');
    await import('../dist/main.mjs');
    const [, win] = await started;
    const view = win.webContents;
    await once(view, 'did-finish-load');
    const script = (source) => view.executeJavaScript(source);
    const until = async (source, timeout = 12500) => {
      const end = Date.now() + timeout;
      do {
        if (typeof source === 'function' ? source() : await script(source)) return;
        await wait(50);
      } while (Date.now() < end);
      throw Error('Renderer did not reach expected state: ' + source);
    };
    await until("!!document.querySelector('.setup .choice .openclaw')");
    await until("document.querySelector('.setup .windowSeat img')?.naturalWidth === 1200");
    await script("document.querySelector('.tryDemo').click()");
    await until("!!document.querySelector('.demoDraft .send')");
    assert.equal(await script("document.querySelector('dialog').ariaLabel"), '演示 · 不访问你的文件');
    assert.equal(await script("document.querySelector('.demoDraft .send').ariaLabel"), '发送示例任务');
    assert.match(await script("document.querySelector('#demo-hint').textContent"), /不会启动 Agent/);
    assert.match(await script("document.querySelector('#demo-task').textContent"), /示例截图/);
    await script("document.querySelector('.demoDraft .send').click()");
    await until("!!document.querySelector('.demoChat .actions')");
    assert.match(await script("document.querySelector('#demo-answer').textContent"), /12 张示例截图/);
    assert.equal(await script(`document.querySelectorAll('.demoChat [aria-describedby="demo-answer"]').length`), 2);
    await script("document.querySelector('.demoChat .actions button:first-child').click()");
    await until("!document.querySelector('dialog')");
    await script("document.querySelector('.tryDemo').click()");
    await until("!!document.querySelector('.demoDraft .send')");
    await script("document.querySelector('.demoDraft .send').click()");
    await until("!!document.querySelector('.demoChat .actions')");
    await script("document.querySelector('.demoChat .actions .primary').click()");
    await until("!!document.querySelector('.demoChat > .primary')");
    assert.match(await script("document.querySelector('#demo-answer').textContent"), /12 张示例截图/);
    await script("document.querySelector('.demoChat > .primary').click()");
    await until("!document.querySelector('dialog') && !!document.querySelector('.setup')");
    assert.equal(sends, 0);
    assert.equal(server.clients.size, 0);
    assert.equal(
      await script("document.querySelector('meta[name=robots]')?.content"),
      'noindex, nofollow, noarchive',
    );
    await script("document.querySelector('.setup .choice .openclaw').closest('button').click()");
    await until("document.querySelector('.timeline')?.textContent.includes('older message')");
    await script(`
      window.timeline=document.querySelector('.timeline');
      window.dropped=false;
      new MutationObserver(()=>{
        if (!window.timeline.isConnected || !window.timeline.textContent.includes('older message') || document.querySelector('.setup'))window.dropped=true;
      }).observe(document.body,{subtree:true,childList:true});
      const el=document.querySelector('.composer textarea');
      el.focus();
      window.demoText=value=>{
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,value);
        el.dispatchEvent(new Event('input',{bubbles:true}));
      };
      window.demoText('hello');
    `);
    await until("!document.querySelector('.send').disabled");
    // Keep the owner's main-history lookup. Switching to local find carries
    // only the input, leaves the draft intact and does not submit the form.
    await script("window.dispatchEvent(new KeyboardEvent('keydown', {key:'f', ctrlKey:true}))");
    await until("!!document.querySelector('dialog[open] input[aria-label=查找主对话]')");
    await script(`(() => {
      const input = document.querySelector('dialog input[aria-label=查找主对话]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Last paragraph');
      input.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await until("!document.querySelector('dialog form button')?.disabled");
    await script("Array.from(document.querySelectorAll('dialog button')).find(b=>b.textContent==='只查找当前已加载的消息').click()");
    await until("document.activeElement?.matches('.chatFind input') && CSS.highlights.has('ck-current')");
    assert.equal(await script("Array.from(CSS.highlights.get('ck-current'))[0].toString()"), 'Last paragraph');
    assert.equal(await script("document.querySelector('.contentsButton').getBoundingClientRect().width"), 0);
    await script("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await until("!CSS.highlights.has('ck-current') && document.activeElement?.matches('.findChat')");
    // A real DOM range takes precedence over the rest of a long reply.
    // Cancelling the quote must preserve the text already in the composer.
    await script(`
      const paragraph = Array.from(document.querySelectorAll('.timeline article.reply p'))
        .find(p => p.textContent === 'older message');
      const part = document.createRange();
      part.setStart(paragraph.firstChild, 6);
      part.setEnd(paragraph.firstChild, 13);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(part);
      paragraph.closest('article').querySelector('[title="引用回复"]').click();
    `);
    await until("!!document.querySelector('.quotePreview')");
    assert.equal(await script("document.querySelector('.quoteBody span[dir]').textContent"), 'message');
    assert.equal(await script("document.querySelector('.composer textarea').placeholder"), '补充问题…');
    assert.equal(await script("document.querySelector('.quotePreview .remove').title"), '移除引用');
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'hello');
    // Exercise paste admission without reading or modifying the system clipboard.
    const paste = (size) => script(`(() => {
      const area = document.querySelector('.composer textarea');
      area.focus();
      area.setSelectionRange(1, 4);
      const data = new DataTransfer();
      data.setData('text/plain', 'a'.repeat(area.maxLength - 5 + ${size}) + '\\r\\n🚲');
      return area.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    })()`);
    assert.equal(await paste(0), true); // Exactly fits by replacing "ell".
    assert.equal(await paste(1), false);
    await until("document.querySelector('.send').disabled && document.querySelector('.composer [role=alert]')?.textContent.includes('未粘贴')");
    await script("document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true}))");
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'hello');
    assert.equal(await script("document.querySelector('.quoteBody span[dir]').textContent"), 'message');
    assert.equal(sends, 0);
    await script("window.demoText('hello again')");
    await until("!document.querySelector('.send').disabled && !document.querySelector('.composer [role=alert]')");
    assert.equal(await paste(1), false);
    await until("!!document.querySelector('.composer [role=alert] button')");
    await script("document.querySelector('.composer [role=alert] button').click()");
    await until("document.activeElement === document.querySelector('.composer textarea') && !document.querySelector('.send').disabled");
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'hello again');
    await script("window.demoText('hello')");
    assert.equal(sends, 0);
    assert(await script(`(() => {
      const remove = document.querySelector('.quotePreview .remove');
      remove.focus();
      remove.click();
      return document.activeElement === document.querySelector('.composer textarea');
    })()`));
    await until("!document.querySelector('.quotePreview')");
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'hello');
    assert.equal(sends, 0);
    assert(await script("document.querySelector('.contentsButton').getBoundingClientRect().width > 0"));
    await script(`
      const trigger = document.querySelector('.contentsButton');
      trigger.focus();
      trigger.click();
    `);
    await until("!!document.querySelector('dialog[open] .contents')");
    await script("document.querySelector('dialog header button').click()");
    await until("!document.querySelector('dialog') && document.activeElement?.matches('.contentsButton')");
    await script("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    assert(await script("document.activeElement === document.querySelector('.contentsButton')"));
    await script("document.querySelector('.contentsButton').click()");
    await until("!!document.querySelector('dialog[open] .contents')");
    assert.deepEqual(
      await script("Array.from(document.querySelectorAll('.contents bdi'), b => b.textContent)"),
      ['First', 'Next'],
    );
    await script(`
      const query=document.querySelector('dialog input[type=search]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(query,'Last paragraph');
      query.dispatchEvent(new Event('input',{bubbles:true}));
    `);
    await until("document.querySelectorAll('.contents button').length === 1");
    await script("document.querySelector('.contents button').click()");
    await until("!document.querySelector('dialog') && document.activeElement?.textContent === 'Next'");
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'hello');
    // Inbox search sees only this window's draft. Opening its first match by
    // keyboard keeps the query, just like a click, and never sends anything.
    await script(`
      window.inboxSearch = document.querySelector('.roster .search input');
      window.inboxSearch.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(window.inboxSearch, '草稿');
      window.inboxSearch.dispatchEvent(new Event('input',{bubbles:true}));
    `);
    await until("document.querySelector('.list .entry .preview')?.textContent.includes('hello')");
    await script("window.inboxSearch.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',bubbles:true}))");
    await until("document.activeElement === document.querySelector('.composer textarea')");
    assert.equal(await script("window.inboxSearch.value"), '草稿');
    await script("document.querySelector('.roster [aria-label=清除搜索]').click()");
    await until("!window.inboxSearch.value && document.activeElement===window.inboxSearch");
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'hello');
    assert.equal(sends, 0);
    await script("document.querySelector('.send').click()");
    await until("!!document.querySelector('.delivery.waiting')");
    // Compare the two ends of the real flight at the same layout. Waiting
    // for a snapshot after it lands would miss a transient scroll range.
    assert(await script(`(() => {
      const bubble = document.querySelector('.delivery.waiting')?.closest('.bubble');
      const area = bubble?.closest('.timeline');
      if (!area) return false;
      const flight = bubble.getAnimations();
      for (const step of flight) step.currentTime = 0;
      const start = bubble.getBoundingClientRect();
      const bounds = area.getBoundingClientRect();
      const {scrollWidth, scrollHeight} = area;
      for (const step of flight) step.finish();
      return start.left >= bounds.left - 1 && start.bottom <= bounds.bottom + 1 &&
        scrollWidth === area.scrollWidth && scrollHeight === area.scrollHeight;
    })()`), 'the sent bubble must start inside the viewport without changing the scroll range');
    await script("window.demoText('next')");
    await until(
      "window.timeline.textContent.includes('before reset') && window.timeline.textContent.includes('reply')",
    );
    assert(
      await script(
        "document.querySelectorAll('.mine').length===1 && !window.timeline.textContent.includes('Reset')",
      ),
    );
    // A focused reply uses the same menu placement as pointer hover.
    // A cramped column previously put Quote over the work receipt.
    await until("!!window.timeline.querySelector('.reply:has(.codeBlock) + .workReceipt button')");
    await script(`
      window.chatColumn = document.querySelector('.conversation');
      window.chatColumn.style.width = '396px';
      window.timeline.querySelector('.reply:has(.codeBlock)').focus({ preventScroll: true });
    `);
    await until(`getComputedStyle(window.timeline.querySelector('.reply:has(.codeBlock) .tools')).visibility === 'visible'`);
    await until("!!window.timeline.querySelector('.table[data-pinned]')");
    const bottomGap = 'window.timeline.scrollHeight - window.timeline.scrollTop - window.timeline.clientHeight';
    assert((await script(bottomGap)) <= 1, 'the table controls must keep the last work receipt in view');
    const receiptHits = await script(`(() => {
      const button = window.timeline.querySelector('.reply:has(.codeBlock) + .workReceipt button');
      const rect = button.getBoundingClientRect();
      return [0.15, 0.5, 0.85].map(x => {
        const hit = document.elementFromPoint(rect.left + x * rect.width, rect.top + rect.height / 2);
        return button.contains(hit) ? 'receipt' : [hit?.tagName, hit?.getAttribute('class'),
          rect.top, window.timeline.getBoundingClientRect().bottom,
          window.timeline.scrollHeight - window.timeline.scrollTop - window.timeline.clientHeight];
      });
    })()`);
    assert.deepEqual(receiptHits, ['receipt', 'receipt', 'receipt']);
    await script("void (window.gridView = window.timeline.querySelector('.table'))");
    assert(await script("window.timeline.querySelector('.tableBar button:first-of-type').disabled"));
    await script("window.timeline.querySelector('.tableBar button:last-child').click()");
    await until("window.timeline.querySelector('.tableBar button:last-child').disabled");
    assert(await script("window.gridView.scrollLeft > 0 && !window.gridView.textContent.includes('4 列')"));
    assert(await script("Math.abs(window.gridView.querySelector('td').getBoundingClientRect().left - window.gridView.getBoundingClientRect().left) < 1"));
    await script("window.timeline.querySelector('.tableBar button:first-of-type').click()");
    await until("window.gridView.scrollLeft === 0");
    await script("window.chatColumn.style.width = ''");
    await until("!window.gridView.hasAttribute('data-pinned')");
    assert((await script(bottomGap)) <= 1, 'a wider pane preserves the end of the reply');
    // A work record hides the inbox on ordinary laptop screens. The very
    // next character after the shortcut belongs to Search, even before RAF.
    for (const modifier of ['ctrlKey', 'metaKey']) {
      await script("window.timeline.querySelector('.workReceipt button').click()");
      await until("document.activeElement?.closest('.record') && !window.inboxSearch.offsetWidth");
      const result = await script(`(() => {
        const editor = document.querySelector('.composer textarea');
        editor.focus();
        const press = (ime) => editor.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'k', ${modifier}: true, bubbles: true, cancelable: true, ...ime
        }));
        const composing = press({ isComposing: true }) && press({ keyCode: 229 }) && document.activeElement === editor;
        const handled = !press({});
        return [composing, handled, document.activeElement === window.inboxSearch, editor.value];
      })()`);
      assert.deepEqual(result, [true, true, true, 'next']);
      await until("!document.querySelector('.record') && document.activeElement === window.inboxSearch");
    }
    assert.equal(sends, 1);
    console.log('Desktop renderer: work records yield to inbox search before typing without disturbing the draft');
    await script("document.querySelector('.roster [aria-label=排序和筛选]').click()");
    await until("!!document.querySelector('.inboxOptions [role=switch]')?.checked");
    await script(`
      document.querySelector('.inboxOptions [role=switch]').click();
      document.querySelector('.inboxOptions button[type=submit]').click();
    `);
    await until("!document.querySelector('dialog') && !!document.querySelector('.listFilter.changed')");
    slow = true;
    await script("document.querySelector('.roster [aria-label=重新检查]').click()");
    await until("!!document.querySelector('.recover')");
    assert(await script("document.querySelector('.send').disabled"));
    await until("!document.querySelector('.recover') && !document.querySelector('.send').disabled");
    assert(await script("!window.dropped && document.querySelector('.composer textarea').value==='next'"));
    const reloaded = once(view, 'did-finish-load');
    view.reload();
    await reloaded;
    await until("document.querySelector('.timeline')?.textContent.includes('before reset')");
    await script("document.querySelector('.roster [aria-label=排序和筛选]').click()");
    await until("!!document.querySelector('.inboxOptions [role=switch]')");
    assert.equal(await script("document.querySelector('.inboxOptions [role=switch]').checked"), false);
    assert.equal(sends, 1);
    await script("document.querySelector('dialog header button').click()");
    await until("!document.querySelector('dialog') && !!document.querySelector('.composer textarea')");
    await script(`
      window.draft = value => {
        const el = document.querySelector('.composer textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      window.draft('check me');
    `);
    await until("!document.querySelector('.send').disabled");
    await script("document.querySelector('.send').click()");
    await until("document.querySelector('.note.prior button')?.disabled === false");
    await script("window.draft('keep me')");
    await script("document.querySelector('.note.prior button').click()");
    await until("document.querySelector('.note.prior')?.textContent.includes('没查到回执')");
    assert(await script("document.querySelector('.send').disabled"));
    assert(await script("document.querySelector('.note.prior').textContent.includes('草稿暂不能发送')"));
    await script("document.querySelector('.priorActions [aria-haspopup=dialog]').click()");
    await until("document.querySelector('dialog[open] pre')?.textContent === 'check me'");
    assert(await script("document.querySelector('dialog[open]').textContent.includes('当前草稿会保留')"));
    await script("document.querySelector('dialog[open] .actions button').click()");
    await until("document.querySelector('dialog[open] h2')?.textContent === '移除上一条暂存？'");
    await script("document.querySelector('dialog[open] .primary').click()");
    await until("document.querySelector('dialog[open] pre')?.textContent === 'check me'");
    await script("document.querySelector('dialog[open] [aria-label=关闭]').click()");
    await until("!document.querySelector('dialog[open]')");
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'keep me');
    assert.equal(sends, 2);
    assert(unconfirmed);
    const refreshList = async () => {
      await until("!!document.querySelector('.roster [aria-label=重新检查]:enabled')");
      await script("document.querySelector('.roster [aria-label=重新检查]').click()");
    };
    // Same catalog key, different underlying conversation. Do not ask this
    // conversation about the old send or offer to clear both messages.
    sessionId = 'replacement';
    await refreshList();
    await until("document.querySelector('.note.prior')?.textContent.includes('原对话的消息待确认')");
    assert(await script("document.querySelector('.send').disabled"));
    assert.equal(await script("document.querySelectorAll('.priorActions button').length"), 1);
    await script("document.querySelector('.priorActions [aria-haspopup=dialog]').click()");
    await until("document.querySelector('dialog[open] pre')?.textContent === 'check me'");
    assert(await script("!document.querySelector('dialog[open]').textContent.includes('核对上一条')"));
    await script("document.querySelector('dialog[open] .actions button').click()");
    await until("document.querySelector('dialog[open] h2')?.textContent === '移除上一条暂存？'");
    sessionId = 'test';
    await refreshList();
    await until("!document.querySelector('dialog[open]') && !!document.querySelector('[aria-label=核对上一条]:enabled')");
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'keep me');
    assert.equal(sends, 2);
    messages.push({
      role: 'user',
      content: 'check me',
      idempotencyKey: unconfirmed + ':user',
      __openclaw: { id: 'confirmed' },
    });
    await script("document.querySelector('.note.prior button')?.click()");
    await until("document.querySelector('.composer')?.textContent.includes('已确认上一条发送成功')");
    assert(await script("!document.querySelector('.liveWork.sending')"));
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'keep me');
    assert.equal(sends, 2);
    console.log('Desktop renderer: uncertain delivery, exact history receipt, no replay and next draft verified');

    const appendReply = async (id, content) => {
      messages.push({ role: 'assistant', content, __openclaw: { id } });
      await refreshList();
    };
    await appendReply('plan', 'Earlier plan\n\n' + 'Check the location.\n\n'.repeat(40));
    await until("document.querySelector('.timeline').textContent.includes('Earlier plan')");
    await script("document.querySelector('.timeline').scrollTop -= 600");
    await until("document.querySelector('.latest')?.textContent === '回到最新消息'");
    const top = await script("document.querySelector('.timeline').scrollTop");
    const unread = "!!document.querySelector('.entry [aria-label=未读]')";
    updatedAt = Date.now();
    await appendReply('follow-up', 'New arrival');
    await until("document.querySelector('.latest[aria-live=polite]')?.textContent === '查看新回复'");
    assert.equal(await script("document.querySelector('.timeline').scrollTop"), top);
    assert(await script(unread));
    await script("document.querySelector('.latest').click()");
    await until("!document.querySelector('.latest')");
    await until('!(' + unread + ')');
    assert(await script("((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2)(document.querySelector('.timeline'))"));
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'keep me');
    assert.equal(sends, 2);
    console.log('Desktop renderer: visible new reply, stable reading position and return with the draft verified');

    // Only words above the question qualify. A later use of those words,
    // including the citation itself, cannot send us to the wrong paragraph.
    messages.push({
      role: 'user', content: '> Earlier plan\n\nWhat changed?', __openclaw: { id: 'question' },
    });
    await appendReply('later-reference', 'Earlier plan revised.');
    const citation = "document.querySelector('.timeline .quoteLookup')";
    await until("!!" + citation + " && document.querySelector('.timeline').textContent.includes('Earlier plan revised.')");
    const questionTop = citation + ".closest('article').getBoundingClientRect().top";
    await until("!document.querySelector('.latest') && ((a) => a.scrollHeight - a.clientHeight - a.scrollTop < 2)(document.querySelector('.timeline'))");
    const atQuestion = await script(questionTop);
    const fullHeight = await script("document.querySelector('.timeline').clientHeight");
    // Open on the first frame of the send motion. It finishes while we read.
    const bubbleStyle = citation + ".closest('.bubble').style";
    await script("Object.assign(" + bubbleStyle + ", {animation:'none',transform:'translateY(8px) scale(.94)'}) && true");
    await script(citation + ".click()");
    await script("Object.assign(" + bubbleStyle + ", {animation:'',transform:''}) && true");
    await until("document.activeElement?.matches('.backToQuote') && CSS.highlights.has('ck-current')");
    await until("document.querySelector('.latest') && document.querySelector('.timeline').clientHeight < " + fullHeight);
    await until(citation + ".getBoundingClientRect().top > innerHeight");
    assert.equal(await script("document.querySelector('.chatFind [role=status]').textContent"), '1 / 1');
    assert.equal(await script("Array.from(CSS.highlights.get('ck-current'))[0].toString()"), 'Earlier plan');
    await script("document.querySelector('.timeline').focus({preventScroll:true})");
    await script("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await until("!CSS.highlights.has('ck-current') && document.activeElement?.matches('.quoteLookup')");
    await until("Math.abs(" + questionTop + " - " + atQuestion + ") < 2");
    await until("!document.querySelector('.latest') && document.querySelector('.timeline').clientHeight === " + fullHeight);
    await until("((a) => a.scrollHeight - a.clientHeight - a.scrollTop < 2)(document.querySelector('.timeline'))");
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'keep me');
    assert.equal(sends, 2);
    console.log('Desktop renderer: earlier quote match, return position, focus and draft verified');

    // The narrow inbox keeps the same conversation mounted, hidden by CSS.
    const displayed = (text) =>
      "document.querySelector('.timeline').textContent.includes(" + JSON.stringify(text) + ")";
    await script("document.querySelector('.conversation').style.display = 'none'");
    updatedAt = Date.now();
    await appendReply('inbox', 'While in the inbox');
    await until(displayed('While in the inbox'));
    assert(await script(unread));
    await script("document.querySelector('.conversation').style.display = ''");
    await until('!(' + unread + ')', 2500);
    assert(await script(`Array.from(document.querySelectorAll('.timeline .mine .bubble'))
      .every(node => node.getAnimations().length === 0)`));

    // Release a prior history after the list announces another arrival.
    // Keep the current response in flight until the old one is rendered.
    holdHistory = true;
    await appendReply('earlier', 'Earlier history');
    await until(() => pendingHistory.length === 1);
    updatedAt++;
    await appendReply('later', 'Newest reply');
    await until(unread);
    pendingHistory.shift()();
    await until(() => pendingHistory.length === 1);
    await until(displayed('Earlier history'));
    assert.equal(await script(displayed('Newest reply')), false);
    assert(await script(unread));
    holdHistory = false;
    pendingHistory.shift()();
    await until(displayed('Newest reply'));
    await until('!(' + unread + ')');
    assert.equal(await script("document.querySelector('.composer textarea').value"), 'keep me');
    assert.equal(sends, 2);
    console.log('Desktop renderer: unread until the current history is visible, including reopening the same pane');

    const searchFor = async (query) => {
      await script(`
        window.inbox = document.querySelector('.roster .search input');
        window.inbox.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(window.inbox, ${JSON.stringify(query)});
        window.inbox.dispatchEvent(new Event('input', { bubbles: true }));
      `);
      await until("document.querySelector('.entry')?.textContent.includes(" + JSON.stringify(query) + ")");
    };
    const inSearch = (key) => script(`window.inbox.dispatchEvent(new KeyboardEvent('keydown', {
      key: ${JSON.stringify(key)}, bubbles: true, cancelable: true
    }))`);
    const selection = () => script(`(() => {
      const field = document.querySelector('.composer textarea');
      return [field.selectionStart, field.selectionEnd, field.selectionDirection];
    })()`);
    await script("document.querySelector('.composer textarea').setSelectionRange(1, 5, 'forward')");
    await searchFor(second.title);
    await inSearch('Enter');
    await until("document.activeElement === document.querySelector('.composer textarea:enabled')");
    assert.equal(await script("document.querySelector('#chat-title').textContent"), second.title);

    // Enter must stay with the IME, including browsers that end composition
    // before dispatching the candidate confirmation key.
    for (const [text, ime] of [['确认预算', { isComposing: true }], ['見積もり', { keyCode: 229 }]]) {
      await script('window.draft(' + JSON.stringify(text) + ')');
      await until('!document.querySelector(".send").disabled');
      assert(await script(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', bubbles: true, cancelable: true, ...${JSON.stringify(ime)}
      }))`));
      assert.equal(await script('document.activeElement.value'), text);
    }
    await script("document.activeElement.setSelectionRange(1, 3, 'backward')");
    holdHistory = true;
    await searchFor('keep me');
    await inSearch('Enter');
    await until(() => pendingHistory.length === 1);
    assert.equal(await script("document.querySelector('.composer textarea:disabled').value"), 'keep me');
    assert.deepEqual(await selection(), [1, 5, 'forward']);
    await searchFor(second.title);
    await inSearch('ArrowDown');
    // ArrowDown selects the first search result. In a background window
    // Chromium keeps activeElement but suspends the :focus pseudo-class.
    const firstFocused = `(() => {
      const first = document.querySelector('.roster .entry');
      return !!first && document.activeElement === first &&
        (!document.hasFocus() || first.matches(':focus'));
    })()`;
    await until(firstFocused);
    holdHistory = false;
    pendingHistory.shift()();
    await until(displayed('Newest reply'));
    await script("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    assert(await script(firstFocused));
    await script("document.activeElement.click()");
    await until("document.activeElement === document.querySelector('.composer textarea:enabled')");
    assert.equal(await script('document.activeElement.value'), '見積もり');
    assert.deepEqual(await selection(), [1, 3, 'backward']);
    assert.equal(sends, 2);
    console.log('Desktop renderer: delayed history preserves keyboard focus, IME confirmation and both draft selections');

    // Another conversation needs the owner while the inbox is narrowed to
    // the budget. Opening a request must not displace that search or draft.
    const summary = "document.querySelector('.roster .butler')";
    const query = "document.querySelector('.roster .search input').value";
    mainAttention = 'approval';
    second.attention = 'approval';
    await refreshList();
    await until(summary + "?.textContent.includes('2 个在等你')");
    assert(await script(summary + ".textContent.startsWith('全部对话 · ')"));
    await script(summary + '.click()');
    await until("document.querySelectorAll('.waitingList button').length === 2");
    const labels = await script(`[...document.querySelectorAll('.waitingList small')]
      .map(row => row.innerText)`);
    assert.equal(labels.length, 2);
    assert(labels.every((label) => label.startsWith('等你确认')));
    assert(await script("document.querySelector('.waitingList').textContent.includes('Budget plan #2')"));
    await script(`[...document.querySelectorAll('.waitingList button')]
      .find(button => button.querySelector('.fill').textContent.startsWith('OpenClaw')).click()`);
    await until("document.querySelector('#chat-title').textContent === 'OpenClaw'");
    assert.equal(await script(query), second.title);
    mainAttention = null;
    await refreshList();
    await until(summary + "?.textContent.includes('1 个在等你')");
    assert.equal(await script(summary + '.textContent'), '1 个在等你');
    await script(summary + '.click()');
    await until("document.querySelector('#chat-title').textContent === " + JSON.stringify(second.title));
    second.attention = null;
    await refreshList();
    await until(summary + "?.textContent.includes('都歇着呢')");
    assert.equal(await script(query), second.title);
    assert.equal(await script("document.querySelector('.composer textarea').value"), '見積もり');
    assert.equal(sends, 2);
    console.log('Desktop renderer: two requests, last request, restored search and draft verified');

    // The search hides the failed main conversation. Do not silently turn
    // a list for viewing failures into an actionable list on a live update.
    mainAttention = 'error';
    second.attention = 'error';
    await refreshList();
    const showFailures = async () => {
      await until(summary + "?.textContent.includes('2 个出了问题')");
      assert(await script(summary + ".textContent.startsWith('全部对话 · ')"));
      await script(summary + '.click()');
      await until("document.querySelectorAll('.waitingList button').length === 2");
      assert.equal(await script("document.querySelector('dialog[open] h2').textContent"), '查看对话状态');
      assert(await script("document.querySelector('.waitingList').textContent.includes('Budget plan #2')"));
    };
    await showFailures();
    second.attention = 'approval';
    await refreshList();
    await until("!document.querySelector('dialog[open]') && " + summary + "?.textContent.includes('1 个在等你')");
    // A scoped summary must show the other status too, even when the
    // button still exposes an unabridged accessible name under an ellipsis.
    assert.equal(await script(summary + '.textContent'), '全部对话 · 1 个在等你 · 1 个出了问题');
    assert(await script(`(() => {
      const button = ${summary}, line = button.querySelector('span');
      const bounds = line.getBoundingClientRect(), box = button.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(line);
      const rects = Array.from(range.getClientRects());
      return line.scrollWidth <= line.clientWidth + 1 && rects.length > 0 && rects.every(r =>
        r.left >= bounds.left - 1 && r.right <= bounds.right + 1 &&
        r.top >= box.top - 1 && r.bottom <= box.bottom + 1);
    })()`), 'Both status counts and labels must fit beside the icons');
    assert.equal(await script(query), second.title);
    assert.equal(await script("document.querySelector('.composer textarea').value"), '見積もり');
    second.attention = 'error';
    await refreshList();
    await showFailures();
    await script(`[...document.querySelectorAll('.waitingList button')]
      .find(button => button.querySelector('.fill').textContent.startsWith('OpenClaw')).click()`);
    await until("document.querySelector('#chat-title').textContent === 'OpenClaw'");
    mainAttention = null;
    await refreshList();
    await until(summary + "?.textContent.includes('1 个出了问题')");
    await script(summary + '.click()');
    await until("document.querySelector('#chat-title').textContent === " + JSON.stringify(second.title));
    // The title and a disabled draft arrive before the history does.
    // Verify editing is restored before we disconnect the fixture.
    await until("!!document.querySelector('.composer textarea:enabled')");
    assert.equal(await script(query), second.title);
    assert.equal(await script("document.querySelector('.composer textarea:enabled').value"), '見積もり');
    assert.equal(sends, 2);
    console.log('Desktop renderer: live failure choices and single destination preserve search and draft');
  }
}
