import { expect, it } from 'vitest';
import { chatPairingText, pairingText } from './pairing-text.js';

const LINK = 'https://registry.example/pair/ps_1#k=secret&c=428613';
const NOW = Date.parse('2030-01-01T00:00:00Z');
const pairing = { name: 'Hermes', code: '428613', link: LINK, expiresAt: NOW + 20 * 60_000 + 500 };

it('ends with the code and link so a tall QR code cannot scroll them away', () => {
  const text = pairingText({ ...pairing, qr: '\n[QR]\n\n', qrImagePath: '/tmp/pair.png', notes: ['Clawket now starts together with this computer.'] });
  expect(text.split('\n')).toEqual([
    'Hermes is ready to pair. Scan this QR code in the Clawket app, or use the code or link below:', '', '[QR]', '',
    'Pairing code: 428613', `Pairing link: ${LINK}`, `Expires: ${new Date(pairing.expiresAt).toLocaleString()}`, '',
    'QR image: /tmp/pair.png', 'Clawket now starts together with this computer.',
  ]);
});

it('says nothing about codes a local pairing does not have', () => {
  expect(pairingText({ name: 'Pi', qr: '[QR]' })).toBe('Pi is ready to pair. Scan this QR code in the Clawket app:\n\n[QR]');
});

it('gives an assistant a message it can forward unchanged, in the chosen language', () => {
  expect(chatPairingText(pairing, ['--for-chat', '--lang', 'zh'], NOW)).toBe(
    `Hermes 可以连接了。\n\n在手机上打开这个链接：\n${LINK}\n\n或者在 Clawket 里输入配对码：428613\n\n链接和配对码只能用一次，20 分钟内有效。不要转发给别人。`);
  expect(chatPairingText(pairing, ['--for-chat', '--lang', 'en'], NOW)).toBe(
    `Hermes is ready to connect.\n\nOpen this link on your phone:\n${LINK}\n\nOr enter this code in the Clawket app: 428613\n\nThey work once, within 20 minutes. Do not forward them.`);
});

it('follows the system language, works with only one of the two, and never invents one', () => {
  expect(chatPairingText({ ...pairing, link: null }, [], NOW, { LANG: 'zh_CN.UTF-8' })).toBe('Hermes 可以连接了。\n\n在 Clawket 里输入配对码：428613\n\n配对码只能用一次，20 分钟内有效。不要转发给别人。');
  expect(chatPairingText({ ...pairing, code: null }, [], NOW, { LANG: 'fr_FR.UTF-8' })).toContain('It works once, within 20 minutes. Do not forward it.');
  expect(() => chatPairingText({ name: 'Pi' }, [], NOW, {})).toThrow('no pairing link or code');
  expect(() => chatPairingText(pairing, ['--lang', 'fr'], NOW, {})).toThrow('--lang takes en or zh');
});
