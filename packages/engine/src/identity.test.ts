import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Refused } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { names, temporaryHome } from '../test/home';
import { Identity } from './identity';

const FILE = 'identity.json';
const DAMAGE = ['', '{', 'null', '[]', '{"v":1,"min":1}', '{"v":1,"min":1,"link":"AAAA","sign":"AAAA"}'];
const pubOf = (identity: Identity) => Buffer.from(identity.keys!.self.pub).toString('base64url');

/** A folder with an identity, as an engine that ran before left it. */
function used(): { home: string; pub: string; room: string; main: string; copy: string } {
  const home = temporaryHome();
  const identity = new Identity(home, false);
  const { room } = identity.need();
  identity.end();
  return { home, pub: pubOf(identity), room, main: join(home, FILE), copy: join(home, `${FILE}.bak`) };
}
const saysLost = (identity: Identity): void => {
  expect(identity.keys).toBeUndefined();
  expect(identity.isLost).toBe(true);
  expect(identity.troubles.length).toBeGreaterThan(0);
  expect(() => identity.need()).toThrow(new Refused({ say: 'error.identityLost' }));
};

describe('an identity', () => {
  it('is made when it is first needed, not before, and stays the same', () => {
    const home = temporaryHome();
    const first = new Identity(home, false);
    expect(first.keys).toBeUndefined();
    expect(first.isLost).toBe(false);
    expect(names(home)).toEqual([]);
    const { room } = first.need();
    expect(names(home)).toEqual([FILE, `${FILE}.bak`]);
    if (process.platform !== 'win32') for (const name of names(home)) expect(statSync(join(home, name)).mode & 0o777).toBe(0o600);
    first.end();
    const later = new Identity(home, true);
    expect(pubOf(later)).toBe(pubOf(first));
    expect(later.need().room).toBe(room);
    expect(later.troubles).toEqual([]);
  });

  it('names its room after the key that signs for it', () => {
    const { room, proof } = new Identity(temporaryHome(), false).need();
    const { key, sig } = proof('some words');
    const raw = Buffer.from(key, 'base64url');
    expect(raw).toHaveLength(32);
    expect(createHash('sha256').update(raw).digest().subarray(0, 16).toString('base64url')).toBe(room);
    const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' });
    expect(verify(null, Buffer.from('some words'), pub, Buffer.from(sig, 'base64url'))).toBe(true);
    expect(verify(null, Buffer.from('other words'), pub, Buffer.from(sig, 'base64url'))).toBe(false);
  });

  it('comes back from its copy, whatever happened to the file, and both are good afterwards', () => {
    let checked = 0;
    for (const text of [undefined, ...DAMAGE]) {
      const { home, pub, main, copy } = used();
      if (text === undefined) rmSync(main);
      else writeFileSync(main, text);
      const identity = new Identity(home, true);
      expect(pubOf(identity), String(text)).toBe(pub);
      expect(identity.troubles.map(({ what }) => what)).toEqual(text === undefined ? [] : ['broken']);
      expect(readFileSync(main, 'utf8')).toBe(readFileSync(copy, 'utf8'));
      identity.end();
      // Now the file alone has to be enough.
      rmSync(copy);
      expect(pubOf(new Identity(home, true))).toBe(pub);
      checked += 1;
    }
    expect(checked).toBe(DAMAGE.length + 1);
    console.log(`identity: ${checked} kinds of damage repaired from the copy`);
  });

  it('makes a damaged copy good again, which no later write would do', () => {
    for (const text of [undefined, ...DAMAGE]) {
      const { home, pub, main, copy } = used();
      if (text === undefined) rmSync(copy);
      else writeFileSync(copy, text);
      new Identity(home, true).end();
      expect(readFileSync(copy, 'utf8')).toBe(readFileSync(main, 'utf8'));
      writeFileSync(main, '{');
      expect(pubOf(new Identity(home, true))).toBe(pub);
    }
  });

  it('is never replaced by a new one when both files are damaged, not at the next start either', () => {
    for (const text of DAMAGE) {
      const { home, main, copy } = used();
      writeFileSync(main, text);
      writeFileSync(copy, text);
      for (let start = 0; start < 3; start += 1) {
        const identity = new Identity(home, false);
        saysLost(identity);
        identity.end();
        const files = names(home);
        expect(files).toHaveLength(2);
        expect(files.every((name) => name.includes('.broken-'))).toBe(true);
        expect(files).toContain(identity.troubles.find(({ kept }) => kept?.startsWith(`${FILE}.broken-`))?.kept);
      }
    }
  });

  it('is lost when it is missing although devices know it', () => {
    saysLost(new Identity(temporaryHome(), true));
  });

  it('is left alone when a newer engine wrote it', () => {
    const { home, main, copy } = used();
    const text = JSON.stringify({ v: 9, min: 9, link: 'something else' });
    const before = readFileSync(copy, 'utf8');
    writeFileSync(main, text);
    const identity = new Identity(home, true);
    // Nothing is damaged, so nobody is asked to start over.
    expect(identity.isLost).toBe(false);
    expect(identity.troubles).toEqual([{ file: FILE, what: 'newer' }]);
    expect(() => identity.need()).toThrow('error.other');
    expect(identity.keys).toBeUndefined();
    expect([readFileSync(main, 'utf8'), readFileSync(copy, 'utf8')]).toEqual([text, before]);
    expect(names(home)).toEqual([FILE, `${FILE}.bak`]);
  });

  it('is not used when the disk did not take it', () => {
    const home = temporaryHome();
    const identity = new Identity(home, false);
    mkdirSync(join(home, `${FILE}.tmp`));
    expect(() => identity.need()).toThrow('error.other');
    expect(identity.keys).toBeUndefined();
    rmSync(join(home, `${FILE}.tmp`), { recursive: true });
    expect(identity.need().room).toHaveLength(22);
    expect(identity.troubles).toEqual([]);
  });
});
