import { inspect } from 'node:util';
import { expect, test } from 'vitest';
import * as link from '../src/index';
import { shake, streams, toHex } from './kit';

/** The ways a value ends up in a log: printed, as JSON, and copied field by field. */
const printed = (value: unknown): string => [
  inspect(value, { depth: 10, maxArrayLength: null, showHidden: true }), JSON.stringify(value), JSON.stringify({ ...(value as object) }),
].join('\n').replace(/\s/g, '');
const forms = (bytes: Uint8Array): string[] => [
  toHex(bytes), link.toBase64Url(bytes), Buffer.from(bytes).toString('base64'), bytes.join(','), JSON.stringify({ ...bytes }).slice(1, -1),
];

test('printing a key, a handshake or a stream shows no secret', async () => {
  const pair = link.KeyPair.create();
  const { hello, greeting, welcome } = await shake(pair);
  const { device } = await streams();
  device.stream.send({ t: 'say' }, new TextEncoder().encode('a private sentence'));
  for (const value of [pair, hello, greeting, welcome, device.stream]) {
    const shown = printed(value);
    for (const form of forms(pair.secret())) expect(shown).not.toContain(form);
    expect(shown).not.toMatch(/#key|#secret|#chain|aprivatesentence/);
  }
  // The same search finds the public key, so it would have found the secret.
  expect(forms(pair.pub).filter((form) => printed(pair).includes(form))).toHaveLength(2);
});

test('an error is a code, with nothing of what caused it', () => {
  const marker = 'c2VjcmV0LW1hcmtlcg';
  const push = { key: new Uint8Array(32), kid: marker };
  const failures = [
    () => new link.KeyPair(new TextEncoder().encode(marker)),
    () => link.seal(push, 'up', {}),
    () => link.seal({ key: marker as never, kid: 'AAAAAAAAAAA' }, 'up', {}),
    () => link.readFailure(new TextEncoder().encode(marker)),
    () => link.writeInvite({ pub: marker, room: marker, code: marker, relay: 'production', near: [] }),
  ];
  for (const fail of failures) {
    let caught: unknown;
    try { fail(); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(link.LinkError);
    expect(`${printed(caught)}${(caught as Error).stack}`).not.toContain(marker);
  }
  console.info(`verified ${failures.length} failures`);
});
