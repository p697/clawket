import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { landingLanguage, renderEndedPage, renderInvitationPage } from './landing-page';

const SESSION = `ps_${'a'.repeat(64)}`;
const invitation = (language: 'zh' | 'en', displayName: string | null = 'Studio Mac', remainingMs = 60_000) => renderInvitationPage(language, {
  backend: 'hermes', sessionId: SESSION, displayName, remainingMs, serverUrl: 'https://registry.example.com',
});

/** Runs the page's own script against the few elements it touches. */
function open(html: string, hash: string, userAgent = 'Safari') {
  const elements = new Map([...html.matchAll(/id="(\w+)"([^>]*)>([^<]*)/g)].map(([, id, attributes, textContent]) =>
    [id, { textContent, hidden: / hidden/.test(attributes), href: /href="([^"]*)"/.exec(attributes)?.[1] }]));
  let now = 0; const timers: Array<() => void> = [];
  runInNewContext(/<script>(.*)<\/script>/s.exec(html)![1], {
    document: { getElementById: (id: string) => elements.get(id), addEventListener: () => {} },
    location: { hash }, navigator: { userAgent }, URLSearchParams, Date: { now: () => now },
    setTimeout: (run: () => void) => timers.push(run),
  });
  return { at: (id: string) => elements.get(id)!, lapse: (ms: number) => { now += ms; timers.forEach(run => run()); } };
}

describe('invitation page', () => {
  it('opens the App with the link from the fragment and shows the code beside it', () => {
    const page = open(invitation('zh'), '#k=KEY_from-link&c=428613');
    expect(page.at('open').href).toBe(`clawket://pair?server=https%3A%2F%2Fregistry.example.com&session=${SESSION}&key=KEY_from-link`);
    expect(page.at('open').textContent).toBe('打开 Clawket');
    expect(page.at('code').textContent).toBe('428 613');
    expect(page.at('codeCard').hidden).toBe(false);
    expect(page.at('browser').hidden).toBe(true);
    expect(open(invitation('zh'), '#k=K&c=ABC234', 'MicroMessenger/8').at('browser').hidden).toBe(false);
  });

  it('says so when the chat app cut the fragment off', () => {
    const page = open(invitation('en', null), '');
    expect(page.at('heading').textContent).toBe('This link is incomplete');
    expect(page.at('sub').hidden).toBe(false);
    expect(page.at('codeCard').hidden).toBe(true);
  });

  it('turns into the ended page when its time is up', () => {
    const page = open(invitation('zh', 'Mac', 60_000), '#k=K&c=428613');
    page.lapse(59_000); expect(page.at('go').hidden).toBe(false);
    page.lapse(2_000); expect(page.at('go').hidden).toBe(true);
    expect(page.at('over').hidden).toBe(false);
  });

  it('keeps a hostile computer name as text and loads nothing from elsewhere', () => {
    const html = invitation('en', '"><script>alert(1)</script>');
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;alert(1)');
    expect(html).not.toMatch(/(?:src|@import|url\()\s*=?["'(]?https?:/);
    expect(html).toContain('https://apps.apple.com/app/id6759597015');
    expect(html).toContain('https://play.google.com/store/apps/details?id=com.p697.clawket');
  });
});

it.each([['expired', '这个链接过期了'], ['used', '这个链接用过了']] as const)('tells people what to say again after a link is %s', (why, title) => {
  const html = renderEndedPage('zh', why);
  expect(html).toContain(title);
  expect(html).toContain('对你的助手再说一次');
  expect(html).toContain('帮我连上 Clawket');
});

it.each([
  ['zh-CN,zh;q=0.9,en;q=0.8', 'zh'], ['zh-Hant-TW', 'zh'], ['ja,en;q=0.8,zh;q=0.5', 'en'], ['ja,zh;q=0.8,en;q=0.5', 'zh'],
  ['en;q=0.4,zh;q=0.9', 'zh'], ['fr', 'en'], ['zh;q=0', 'en'], [null, 'en'],
] as const)('answers %s in %s', (header, language) => {
  expect(landingLanguage(header)).toBe(language);
});
