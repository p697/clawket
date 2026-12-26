import assert from 'node:assert/strict';
import { openPage, runCheck, waitFor } from './page.mjs';

runCheck('wallpaper', async () => {
  const page = await openPage({ width: 390, touch: true });
  await page.before(() => {
    const tell = (event) => window.__clawket(JSON.stringify({ v: 1, run: 'sample', ...event }));
    const initial = {
      mode: 'system', scheme: 'light', accent: 'jadeGreen', textScale: 1, chatFont: 1, reduceMotion: true,
      bubble: { style: 'solid', opacity: 1 }, avatars: true, usage: false, wallpaper: { kind: 'plain', blur: 0, dim: 0 },
    };
    window.paint = (scheme, kind) => {
      const dark = scheme === 'dark';
      tell({ t: 'look', look: {
        ...initial, scheme,
        wallpaper: { kind, id: kind === 'photo' ? 'current' : undefined, blur: 5, dim: .2 },
        chat: kind === 'plain' ? undefined : {
          outgoing: dark ? '#366452' : '#b5e9c5', ink: dark ? 'white' : 'black', incoming: dark ? '#202623' : 'white',
          edge: 'transparent', stroke: 0, gradient: dark ? ['#152e22', '#112222', '#16161a'] : ['#ddece0', '#f4f9fc', '#d9ece5'],
          doodle: dark ? 'white' : '#315f45', doodleOpacity: .09,
        },
      } });
    };
    window.ReactNativeWebView = {
      postMessage(json) {
        if (JSON.parse(json).t === 'hello') tell({
          t: 'boot', kind: 'phone', form: 'phone', os: 'ios', online: false, look: initial,
          insets: { top: 44, right: 0, bottom: 24, left: 0, keyboard: 0 },
          can: { pages: [] }, language: 'zh-Hans', rtl: false,
          prefs: { demo: '1' }, links: [], sources: [], access: { full: true, canAdd: false, rules: [] },
        });
      },
    };
  });
  await page.load('experience');
  const exists = (query) => page.run((selector) => !!document.querySelector(selector), query);
  await waitFor(() => exists('.row[data-key$="claude-code:home"]'), 'saved conversation');
  await page.tap('.row[data-key$="claude-code:home"]');
  await waitFor(() => exists('.reply'), 'its replies');
  assert.equal(await exists('.wallpaper'), false);
  for (const [scheme, kind] of [['light', 'pattern'], ['dark', 'pattern'], ['light', 'photo']]) {
    await page.run((theme, type) => window.paint(theme, type), scheme, kind);
    await waitFor(() => exists(`[data-theme="${scheme}"] svg.wallpaper pattern`), 'saved pattern or unavailable-photo fallback');
    await page.settle();
    assert.equal(await page.run(() => document.querySelectorAll('svg.wallpaper pattern path').length), 8);
    assert.equal(await page.run(() => getComputedStyle(document.querySelector('.bubble')).backgroundColor),
      scheme === 'light' ? 'rgb(181, 233, 197)' : 'rgb(54, 100, 82)');
    assert.equal(await page.run(() => getComputedStyle(document.querySelector('.reply')).backgroundColor),
      scheme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(32, 38, 35)');
    await page.shoot(`wallpaper-${scheme}-${kind}`);
    assert.deepEqual((await page.inspect()).problems, []);
  }
  await page.run(() => window.paint('light', 'plain'));
  await waitFor(async () => !(await exists('.wallpaper')), 'a plain page again');
  assert.equal(await page.run(() => document.documentElement.style.getPropertyValue('--chat-mine')), '');
  page.close();
  return 'saved palette in both schemes, fallback when an image is missing and restoration of plain styling';
});
