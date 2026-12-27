import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, describe, expect, it } from 'vitest';
import { buildPage } from '../build.mjs';
import { policyOf } from '../csp.mjs';

const out = mkdtempSync(path.join(tmpdir(), 'clawket-ui-build-'));
const read = (file: string) => readFileSync(path.join(out, file), 'utf8');
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('the built page', () => {
  it('for a phone is one classic script and one stylesheet beside the page, under a policy that comes first', async () => {
    writeFileSync(path.join(out, 'kept.txt'), 'not of the build');
    const page = await buildPage({ target: 'phone', out });
    const html = read('index.html');
    expect(html).toMatch(/<head>\s*<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src file:/);
    expect(html.match(/<script[^>]*>/g)).toEqual(['<script src="ui.js">']);
    expect([...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(([, address]) => address)).toEqual(['img/icon.png', 'ui.css', 'ui.js']);
    expect(readdirSync(out).sort()).toEqual(['img', 'index.html', 'kept.txt', 'lang', 'licenses.txt', 'ui.css', 'ui.js']);
    expect(readdirSync(path.join(out, 'img')).sort()).toEqual([...page.pictures].sort());
    expect(page.pictures.length).toBeGreaterThan(5);
  });

  it('uses nothing a page from a file does not have', () => {
    const script = read('ui.js');
    expect(script.length).toBeGreaterThan(50_000);
    expect(script).not.toContain('sampleBar');
    expect(script).not.toContain('The home page is slow and the menu is hard to find');
    expect(script).not.toMatch(/\bimport\s*\(|\blocalStorage\b|\bindexedDB\b|\bcrypto\.subtle\b|\bnew Worker\b|(?<![.\w])fetch\(/);
    expect(read('ui.css')).not.toMatch(/@font-face|url\(/);
  });

  it('has the words of every language as a script, with both catalogs', () => {
    const files = readdirSync(path.join(out, 'lang'));
    expect(files.length).toBeGreaterThan(18);
    for (const file of files) {
      const window: { clawketWords?: { language: string; phrases: Record<string, string> } } = {};
      runInNewContext(read(`lang/${file}`), { window });
      expect(window.clawketWords?.language).toBe(file.replace('.js', ''));
      expect(window.clawketWords?.phrases).toMatchObject({ 'home.tabAll': expect.any(String), 'state.run': expect.any(String) });
    }
  });

  it('names what it bundles', () => {
    const entries = read('licenses.txt').split(/\n-{72}\n\n/);
    for (const notice of entries) expect(notice).toMatch(/^\S+ \d+\.\d+\.\d+[^\n]*\n\n\S/);
    const names = entries.map((notice) => notice.split('\n')[0]);
    expect(names).toEqual(expect.arrayContaining([
      expect.stringMatching(/^react 19\./), expect.stringMatching(/^react-dom 19\./), expect.stringMatching(/^scheduler /),
    ]));
  });

  it('for the web leaves the policy to the headers', async () => {
    await buildPage({ target: 'web', relay: 'relay.invalid', out });
    expect(read('index.html')).not.toContain('Content-Security-Policy');
    expect(JSON.parse(read('headers.json'))).toEqual({ 'Content-Security-Policy': policyOf('web', 'relay.invalid') });
  });
});

describe('the policy of a target', () => {
  it('lets the web page talk to its own relay only', () => {
    expect(policyOf('web', 'relay.invalid')).toMatch(/connect-src wss:\/\/relay\.invalid;.*frame-ancestors 'none'; require-trusted-types-for 'script'$/);
    expect(() => policyOf('web', undefined)).toThrow('relay');
    expect(() => policyOf('web', 'a.invalid; script-src *')).toThrow('relay');
  });

  it('never allows a script of another origin or one written into the page', () => {
    for (const policy of [policyOf('phone', undefined), policyOf('desktop', undefined), policyOf('web', 'relay.invalid')]) {
      expect(policy).toMatch(/^default-src 'none'; script-src (?:file:|clawket-app:|'self');/);
    }
    expect(() => policyOf('watch', undefined)).toThrow('Unknown target');
  });
});
