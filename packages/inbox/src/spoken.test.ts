import { describe, expect, it } from 'vitest';
import { commandOf, sanitizeUserMessageText, shouldHideMessage, spoken, stripOpenClawInputContext } from './spoken';

describe('sanitizeUserMessageText', () => {
  it('strips gateway prefixes and bracketed system message blocks from user text', () => {
    const input = 'System: [2026-03-01 23:51:03 GMT+8] Model switched.\n\n[Sun 2026-03-01 23:52 GMT+8] 好嘞\n\n[System: hidden context]';
    expect(sanitizeUserMessageText(input)).toBe('好嘞');
  });
});

describe('shouldHideMessage', () => {
  it('hides user messages that start with the OpenClaw runtime context prefix', () => {
    expect(shouldHideMessage({
      role: 'user',
      text: 'OpenClaw runtime context\n\nhello',
    })).toBe(true);
  });

  it('matches the runtime context prefix after gateway-injected wrappers are stripped', () => {
    expect(shouldHideMessage({
      role: 'user',
      text: 'System: [2026-03-01 23:51:03 GMT+8] Model switched.\n\n[Sun 2026-03-01 23:52 GMT+8] OpenClaw runtime context\n\nhello',
    })).toBe(true);
  });

  it('does not hide assistant messages with the same text prefix', () => {
    expect(shouldHideMessage({
      role: 'assistant',
      text: 'OpenClaw runtime context\n\nhello',
    })).toBe(false);
  });
});

it('strips only the exact leading CLI resume envelope without losing the user prompt', () => {
  const prefix = "OpenClaw resumed this CLI session after prompt content changed. Follow the current turn's instructions; changed=system-prompt,prompt-tools.";
  expect(sanitizeUserMessageText(prefix + '\n\n你好')).toBe('你好');
  expect(sanitizeUserMessageText('Explain: ' + prefix)).toBe('Explain: ' + prefix);
  expect(sanitizeUserMessageText('```\n' + prefix + '\n\n你好\n```')).toContain(prefix);
});

it('renders the exact installed-skill instruction as a concise reference without hiding quoted examples', () => {
  const prefix = 'Use the installed skill "weather" for this request. Read its instructions with skill_view before proceeding.';
  expect(sanitizeUserMessageText(prefix + '\nTokyo tomorrow')).toBe('$weather\nTokyo tomorrow');
  expect(sanitizeUserMessageText('Explain: ' + prefix)).toContain(prefix);
});

it('compacts valid document context without displaying extracted content or hiding malformed text', () => {
  const text = 'Summarize\n\n<clawket-document-context>\n' + JSON.stringify([{ name: 'report.pdf', text: 'Long extracted content' }]) + '\n</clawket-document-context>';
  expect(sanitizeUserMessageText(text)).toBe('Summarize\n\n📎 report.pdf');
  const malformed = 'Example\n\n<clawket-document-context>\nnot json\n</clawket-document-context>';
  expect(sanitizeUserMessageText(malformed)).toContain('not json');
});

const skillInput = "Use the following explicitly referenced skills for this request. Read each skill's SKILL.md before acting:\n- apple-notes\n\nUser request:\n$apple-notes\n\nWhat is this?";
const fileInput = '[media attached: media://inbound/report.pdf (application/pdf)]\nRead this\n[media attached: media://inbound/report.pdf]\n\n<file name="report.pdf" mime="application/pdf">\n<<<EXTERNAL_UNTRUSTED_CONTENT id="abc123">>>\nprivate extracted text\n<<<END_EXTERNAL_UNTRUSTED_CONTENT id="abc123">>>\n</file>';
it('recovers the original skill request and document caption', () => {
  expect(stripOpenClawInputContext(skillInput)).toBe('$apple-notes\n\nWhat is this?');
  expect(stripOpenClawInputContext(fileInput)).toBe('Read this');
});
it('preserves quoted, malformed and unmatched wrappers', () => {
  for (const text of ['Explain: '+skillInput, '```\n'+fileInput+'\n```', fileInput.replace('id="abc123">>>\n</file>', 'id="other">>>\n</file>'), fileInput+'\nExtra user text', skillInput.replace('$apple-notes', '$other')]) expect(stripOpenClawInputContext(text)).toBe(text);
});

it('reads a command of Claude Code as it was typed', () => {
  const skill = '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the <b>login</b> page\nand the menu</command-args>';
  expect(spoken(skill)).toBe('/review the <b>login</b> page\nand the menu');
  expect(spoken('<system-reminder>context</system-reminder>\n<command-message>tidy</command-message>\n<command-name>/tidy</command-name>')).toBe('/tidy');
  const compact = '<command-name>/compact</command-name>\n  <command-message>compact</command-message>\n  <command-args></command-args>';
  expect([spoken(compact), commandOf(compact)]).toEqual(['', { text: '/compact', local: true }]);
  for (const words of ['Explain <command-name>/model</command-name> please', '<command-name>/model</command-name> does nothing']) {
    expect([spoken(words), commandOf(words)]).toEqual([words, undefined]);
  }
});
