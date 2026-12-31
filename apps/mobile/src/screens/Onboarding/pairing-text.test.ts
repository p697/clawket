import { readPairingText } from './pairing-text';

const secret = 'A'.repeat(43);
const session = `ps_${'A'.repeat(22)}`;
const link = `https://registry.clawket.ai/pair/${session}#k=${secret}`;

it.each([
  ['123456', { kind: 'code', code: '123456' }],
  [' 123-456 ', { kind: 'code', code: '123456' }],
  ['abc 234', { kind: 'code', code: 'ABC234', backendKind: 'hermes' }],
  ['Your code is 482 913. It expires soon.', { kind: 'code', code: '482913' }],
  ['配对码：482913，后端 codex', { kind: 'code', code: '482913' }],
  ['Pairing code: KMN-PQR', { kind: 'code', code: 'KMNPQR', backendKind: 'hermes' }],
])('finds the code in %j', (text, expected) => { expect(readPairingText(text)).toEqual(expected); });

it('prefers the link in a whole reply, whatever surrounds it', () => {
  for (const text of [link, `Done! Open ${link} or type 482913.`, `链接：${link}。\n六位码：482913`, `**${link}**`, `(${link})`]) {
    expect(readPairingText(text)).toMatchObject({ kind: 'link', url: link });
  }
});

it.each([
  '', 'I ran the command.', 'Released 2026-12-31', 'order 12345678', 'CLAWKET is ready', '+86 138 0013 8000',
  'npx -y @p697/clawket@3.1.25 pair --backend openclaw', 'https://example.com/123456',
])('never submits %j by itself', (text) => { expect(readPairingText(text)).toBeNull(); });

it('names the Agent a link belongs to', () => {
  expect(readPairingText(link.replace('registry.', 'codex-registry.'))).toMatchObject({ kind: 'link', backendKind: 'codex' });
  expect(readPairingText(link)).toMatchObject({ kind: 'link', backendKind: 'openclaw' });
});

it('knows a link that was cut short', () => {
  expect(readPairingText(`https://registry.clawket.ai/pair/${session}`)).toEqual({ kind: 'broken_link' });
});
