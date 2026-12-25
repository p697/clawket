import { expect, test } from 'vitest';
import { addressBytes, addressText, isPrivateAddress, type Address } from '../src/address';
import { fromBase64Url, toBase64Url } from '../src/bytes';
import { readInvite, writeInvite, type Invite } from '../src/invite';
import { codeFrom, vectors } from './kit';

interface Vectors {
  valid: { text: string; invite: Invite }[];
  public: { text: string; near: Address[] }[];
  newer: { why: string; text: string }[];
  refused: { why: string; text: string }[];
}
const { valid, public: open, newer, refused } = vectors<Vectors>('invite');
const PAGE = 'https://web.clawket.ai/link#1.';

test('an invitation has one text, and it reads back', () => {
  for (const { text, invite } of valid) {
    expect(writeInvite(invite)).toBe(text);
    expect(readInvite(text)).toEqual(invite);
    expect(readInvite(`\n ${text} `)).toEqual(invite);
  }
  console.info(`verified ${valid.length} invitations`);
});

test('anything else is no invitation, and a newer one is told apart', () => {
  for (const { why, text } of refused) expect(readInvite(text), why).toBeUndefined();
  for (const { why, text } of newer) expect(readInvite(text), why).toBe('newer');
  console.info(`verified ${refused.length} refused and ${newer.length} newer texts`);
});

test('no cut invitation passes, whether bytes or letters are missing', () => {
  let cut = 0;
  for (const { text } of valid) {
    const bytes = fromBase64Url(text.slice(PAGE.length))!;
    for (let size = 0; size < bytes.length; size += 1, cut += 1) expect(readInvite(PAGE + toBase64Url(bytes.subarray(0, size)))).toBeUndefined();
    for (let size = 0; size < text.length; size += 1, cut += 1) expect(readInvite(text.slice(0, size))).toBeUndefined();
  }
  expect(cut).toBeGreaterThan(500);
  console.info(`verified ${cut} cut invitations`);
});

test('a device is never sent to an address outside the local network', async () => {
  for (const { text, near } of open) {
    const invite = readInvite(text);
    expect(invite).toMatchObject({ near });
  }
  const { invite } = valid[0]!;
  const write = (change: Partial<Invite>) => codeFrom(() => writeInvite({ ...invite, ...change }));
  const near = (host: string, port = 80) => ({ near: [{ host, port }] });
  for (const change of [
    near('8.8.8.8'), near('127.0.0.1'), near('::1'), near('computer.local'), near('10.0.0.1', 0), near('10.0.0.1', 65_536), near('10.0.0.1', 1.5),
    { near: Array.from({ length: 5 }, () => ({ host: '10.0.0.1', port: 80 })) },
    { pub: invite.room }, { room: invite.pub }, { code: '' }, { code: `${invite.code}=` },
    { relay: { origin: 'http://relay.example.com' } }, { relay: { origin: 'https://relay.example.com/' } }, { relay: { origin: 'https://' } },
    { relay: { origin: `https://${'a'.repeat(64)}.example` } }, { relay: { origin: `https://${'a.'.repeat(130)}example` } },
  ]) expect(await write(change), JSON.stringify(change)).toBe('bad_invite');
});

test('private addresses are told from public ones at their borders', () => {
  const yes = [
    '10.0.0.0', '10.255.255.255', '172.16.0.0', '172.31.255.255', '192.168.0.0', '169.254.0.1', '100.64.0.0', '100.127.255.255',
    'fc00::', 'fdff::1', 'fe80::1', 'febf::1', 'FE80::1',
  ];
  const no = [
    '9.255.255.255', '11.0.0.0', '172.15.0.1', '172.32.0.1', '192.167.0.1', '192.169.0.1', '169.253.0.1', '100.63.0.1', '100.128.0.1', '0.0.0.0', '127.0.0.1',
    '255.255.255.255', '224.0.0.1', '::', '::1', 'fbff::1', 'fec0::1', 'ff02::1', '2001:db8::1', '::ffff:10.0.0.1', '::ffff:a00:1',
    '', 'localhost', '10.0.0', '10.0.0.1.', '010.0.0.1', '10.0.0.256', '0x0a.0.0.1', '10.0.0.1:80', 'fe80::1%en0', '[fe80::1]', 'fe80:::1', 'fe80::1::2',
    'fe80:0:0:0:0:0:0:0:1', 'fe80:0:0:0:0:0:0', 'fe80::0:0:0:0:0:0:0', 'fe80::12345',
  ];
  for (const host of yes) expect(isPrivateAddress(host), host).toBe(true);
  for (const host of no) expect(isPrivateAddress(host), host).toBe(false);
  for (const [long, short] of [
    ['fd00:0:0:0:0:0:0:1', 'fd00::1'], ['fd00:0:0:1:0:0:0:1', 'fd00:0:0:1::1'], ['fd00:0:1:0:1:0:1:1', 'fd00:0:1:0:1:0:1:1'], ['0:0:0:0:0:0:0:0', '::'], ['FD00::0ABC', 'fd00::abc'],
    ['fd00:1:1:1:1:1:0:0', 'fd00:1:1:1:1:1::'], ['10.1.2.3', '10.1.2.3'],
  ] as const) expect(addressText(addressBytes(long)!)).toBe(short);
  console.info(`verified ${yes.length} private and ${no.length} other addresses`);
});
