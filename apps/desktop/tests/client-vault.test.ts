import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { KeyPair, toBase64Url } from '@clawket/link';
import type { Echo, KeptConv } from '@clawket/inbox';
import { scheme } from '../src/client/scheme';
import { Vault } from '../src/client/vault';

const temp: string[] = [];
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'clawket-window-'));
  temp.push(dir);
  return dir;
};
afterEach(() => { for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const fixture = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret' as const,
  encryptString: (text: string) => Buffer.from(text).reverse(),
  decryptString: (bytes: Buffer) => bytes.reverse().toString(),
};

it('exposes only the public identity, persists bound keys, refuses mismatches and drops the device', () => {
  const file = join(folder(), 'vault');
  const vault = new Vault(file, fixture);
  const computer = KeyPair.create();
  const pub = toBase64Url(computer.pub);
  const pair = vault.create(pub);
  const link = { ...pair, pub, name: 'Work', room: 'x', invited: 'https://first.invalid', relay: 'https://relay.invalid', near: [] };
  expect(vault.create(pub)).toEqual(pair);
  expect(() => vault.save({ ...link, key: pub })).toThrow(/Mismatched/);
  vault.save(link);
  const restored = new Vault(file, fixture);
  expect(restored.links).toEqual([link]);
  expect(restored.create(pub)).toEqual(pair);
  const shared = restored.dh(pair.id, pub);
  for (let n = 0; n < 40; n++) expect(restored.dh(pair.id, pub)).toEqual(shared);
  for (let n = 0; n < 29; n++) restored.dh(pair.id, toBase64Url(KeyPair.create().pub));
  expect(() => restored.dh(pair.id, toBase64Url(KeyPair.create().pub))).toThrow();
  restored.drop(pair.id);
  expect(() => restored.dh(pair.id, pub)).toThrow();
  expect(new Vault(file, fixture).links).toEqual([]);
});

it('expires unused keys, refuses invalid points, and never rewrites a damaged vault', () => {
  const file = join(folder(), 'vault');
  writeFileSync(file, 'broken');
  const vault = new Vault(file, fixture);
  const pub = toBase64Url(KeyPair.create().pub);
  const pair = vault.create(pub, 1);
  expect(() => vault.dh(pair.id, toBase64Url(new Uint8Array(32)), 10)).toThrow();
  expect(() => vault.dh(pair.id, pub, 600_001)).toThrow();
  vault.keep({ t: 'keep/draft', key: 'new', draft: { text: 'private' } });
  vault.flush();
  expect(readFileSync(file, 'utf8')).toBe('broken');
});

it('restores drafts with opaque handles and refuses changed or unselected files', async () => {
  const home = folder(), file = join(home, 'vault'), sample = join(home, 'note.txt');
  writeFileSync(sample, 'hello');
  const vault = new Vault(file, fixture);
  const [pic] = await vault.pick([sample]);
  expect(JSON.stringify(pic)).not.toContain(home);
  vault.keep({ t: 'keep/draft', key: 'new', draft: { text: 'private', pics: [pic] } });
  vault.flush();
  const restored = new Vault(file, fixture);
  expect(restored.last?.drafts.new.text).toBe('private');
  expect(restored.pic(pic.id, 0, 2)).toEqual({ more: true, data: Buffer.from('he').toString('base64') });
  expect(() => restored.pic(sample, 0, 5)).toThrow();
  writeFileSync(sample, 'changed');
  expect(() => restored.pic(pic.id, 0, 5)).toThrow();
});

it('serves only packaged page resources and granted media under the fixed origin and CSP', async () => {
  const dir = folder();
  writeFileSync(join(dir, 'index.html'), 'page');
  writeFileSync(join(dir, 'owner.token'), 'not for pages');
  const serve = scheme(dir, "default-src 'none'", async () => new Response('media'));
  const read = (path: string) => serve(new Request('clawket-app://ui/' + path));
  expect(await (await read('')).text()).toBe('page');
  expect((await read('')).headers.get('content-security-policy')).toBe("default-src 'none'");
  expect(await (await read('media?ref=f')).text()).toBe('media');
  for (const path of ['owner.token', 'img/../owner.token', '%2e%2e%2fowner.token', 'ui.js']) expect((await read(path)).status).toBe(404);
  expect((await serve(new Request('clawket-app://peer/index.html'))).status).toBe(404);
});


it('forgets only the removed computer, including delayed writes and unsent first messages', async () => {
  const root = folder(), file = join(root, 'vault'), note = join(root, 'note.txt');
  writeFileSync(note, 'selected');
  const vault = new Vault(file, fixture);
  const pub = toBase64Url(KeyPair.create().pub);
  const link = { ...vault.create(pub), pub, name: 'A', room: 'x', invited: 'https://first.invalid', relay: 'https://relay.invalid', near: [] };
  vault.save(link);
  const [pic] = await vault.pick([note]);
  const key = link.id + '/hermes:main';
  const echo: Echo = { key, nonce: '1', text: 'pending', pics: [], at: 1, state: 'unsure' };
  const first = { ...echo, key: undefined, create: { agent: link.id + '/codex', text: 'pending' } } as Echo;
  const delayed = () => {
    vault.keep({ t: 'keep/ui', ui: { key } });
    vault.keep({ t: 'keep/conv', key, conv: { key, conv: { key }, at: 1 } as KeptConv });
    vault.keep({ t: 'keep/draft', key, draft: { text: 'private', pics: [pic] } });
    vault.keep({ t: 'keep/outbox', outbox: [echo, first, { ...echo, key: 'here/hermes:main' }] });
  };
  vault.keep({ t: 'keep/draft', key: 'here/hermes:main', draft: { text: 'keep' } });
  delayed();
  expect(vault.last?.outbox).toHaveLength(3);
  vault.drop(link.id);
  delayed();
  vault.flush();
  const restored = new Vault(file, fixture);
  expect(restored.last?.ui).toEqual({});
  expect(restored.last?.drafts).toEqual({ 'here/hermes:main': { text: 'keep' } });
  expect(restored.last?.conv).toBeUndefined();
  expect(restored.last?.outbox.map(e => e.key)).toEqual(['here/hermes:main']);
  expect(() => restored.pic(pic.id, 0, 3)).toThrow();
  expect(restored.create(pub).key).not.toBe(link.key);
  expect(readFileSync(note, 'utf8')).toBe('selected');
});

it('does not report a change when the encrypted file cannot be replaced', () => {
  const file = join(folder(), 'vault');
  let blocked = true;
  const vault = new Vault(file, { ...fixture, encryptString(text) {
    if (blocked) throw new Error('unavailable');
    return fixture.encryptString(text);
  } });
  const pub = toBase64Url(KeyPair.create().pub);
  const link = { ...vault.create(pub), pub, name: 'A', room: 'x', invited: 'https://first.invalid', relay: 'https://relay.invalid', near: [] };
  expect(() => vault.save(link)).toThrow();
  expect(vault.links).toEqual([]);
  blocked = false;
  vault.save(link);
  blocked = true;
  expect(() => vault.drop(link.id)).toThrow();
  expect(vault.links).toEqual([link]);
  expect(new Vault(file, fixture).links).toEqual([link]);
});

it('boots with the active draft and defers the rest without altering storage', () => {
  const vault = new Vault('unused');
  for (let i = 0; i < 32; i++) vault.keep({ t: 'keep/draft', key: 'here/codex:' + i, draft: { text: 'x'.repeat(350_000) } });
  vault.keep({ t: 'keep/ui', ui: { key: 'here/codex:31' } });
  const { last, deferred } = vault.boot();
  expect(last?.drafts['here/codex:31'].text).toHaveLength(350_000);
  expect(deferred.length).toBe(30);
  expect(JSON.stringify(last).length).toBeLessThan(1024 * 1024);
  expect(Object.keys(vault.last!.drafts)).toHaveLength(32);
  vault.flush();
});
