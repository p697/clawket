import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KeyPair } from '@clawket/link/dh';
import { pairingFingerprint, type PairingKind } from '@clawket/link/fingerprint';
import { readInvite, writeInvite, type Invite } from '@clawket/link/invite';
import { seal, unseal, type SealUse } from '@clawket/link/seal';

/** The phone lowers and resolves the package its own way, so it checks the shared vectors as well. */
function vectors<T>(name: string): T[] {
  const file = join(__dirname, '../../../../packages/link/test/vectors', `${name}.json`);
  const value = JSON.parse(readFileSync(file, 'utf8')) as T[] | { valid: T[] };
  const list = Array.isArray(value) ? value : value.valid;
  expect(list.length).toBeGreaterThan(0);
  return list;
}

test('the phone computes the fingerprints the computer lists', () => {
  for (const { agent, kind, value, fp } of vectors<{ agent: string; kind: PairingKind; value: string; fp: string | null }>('replaces')) {
    expect(pairingFingerprint(agent, kind, value)).toBe(fp ?? undefined);
  }
});

test('the phone reads and writes the shared invitations', () => {
  for (const { text, invite } of vectors<{ text: string; invite: Invite }>('invite')) {
    expect(readInvite(text)).toEqual(invite);
    expect(writeInvite(invite)).toBe(text);
  }
});

test('the phone opens what was sealed elsewhere, and what it seals opens again', () => {
  for (const { use, kid, key, json, sealed } of vectors<{ use: SealUse; kid: string; key: string; json: string; sealed: string }>('seal')) {
    const push = { key: new Uint8Array(Buffer.from(key, 'hex')), kid };
    const value: unknown = JSON.parse(json);
    expect(unseal(push, use, new Uint8Array(Buffer.from(sealed, 'base64url')))).toEqual(value);
    expect(unseal(push, use, seal(push, use, value as object))).toEqual(value);
  }
});

test('two keys made on the phone agree on a secret', async () => {
  const [one, two] = [KeyPair.create(), KeyPair.create()];
  expect(Buffer.from(await one.dh(two.pub)).equals(Buffer.from(await two.dh(one.pub)))).toBe(true);
});
