/*
 * What a person wrote in a user row. Agents and their clients put context of their own around it, and
 * some rows hold nothing else. Every client words these rules once, here.
 */
import { formatMessageText } from './message-display';

/** Exact CLI resume envelope only; preserve its actual user prompt. */
export function stripCliResumeContext(text: string): string {
  return text.replace(/^OpenClaw resumed this CLI session after prompt content changed\.\s+Follow the current turn's instructions; changed=[a-z-]+(?:,[a-z-]+)*\.\r?\n\r?\n/, '');
}

function compactDocumentContext(text: string): string {
  const prefix = '\n\n<clawket-document-context>\n';
  const suffix = '\n</clawket-document-context>';
  const start = text.lastIndexOf(prefix);
  if (start < 0 || !text.endsWith(suffix) || text.length - start > 400_000) return text;
  try {
    const files: unknown = JSON.parse(text.slice(start + prefix.length, -suffix.length));
    if (!Array.isArray(files) || !files.length || files.length > 6
      || files.some((file) => !file || typeof file.name !== 'string' || !file.name || file.name.length > 200 || typeof file.text !== 'string')) return text;
    return [text.slice(0, start), files.map((file) => `📎 ${file.name}`).join('\n')].filter(Boolean).join('\n\n');
  } catch { return text; }
}

export function sanitizeUserMessageText(text: string): string {
  text = compactDocumentContext(text);
  const concise = text.replace(/^Use the installed skill "([a-zA-Z0-9][a-zA-Z0-9._/-]{0,127})" for this request\. Read its instructions with skill_view before proceeding\.(?=\s|$)/, (_, name: string) => `$${name}`);
  return formatMessageText(stripCliResumeContext(concise), {
    stripGatewayPrefixes: true,
    stripBracketedSystemMessageBlocks: true,
  });
}

/** A user row that holds OpenClaw's own context and nothing a person wrote. */
export function shouldHideMessage(input: Readonly<{ role: string; text: string }>): boolean {
  return input.role === 'user' && sanitizeUserMessageText(input.text).startsWith('OpenClaw runtime context');
}

/** Decode known model-input envelopes only. Callers must verify native CLI provenance. */
export function stripOpenClawInputContext(text: string): string {
  const skill = /^Use the following explicitly referenced skills for this request\. Read each skill's SKILL\.md before acting:\n((?:- [^\n]+\n){1,32})\nUser request:\n\n?([\s\S]*)$/.exec(text);
  if (skill && skill[1].length < 16_384) {
    const names = skill[1].trimEnd().split('\n').map(line => /^- ([a-zA-Z0-9][a-zA-Z0-9._/-]{0,127})(?: \([^\n]+\))?$/.exec(line)?.[1]);
    if (names.every(name => name && skill[2].includes(`$${name}`))) text = skill[2];
  }
  const first = /^\[media attached: (media:\/\/inbound\/[^\s\]\r\n]+) \(([a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+)\)\]\r?\n/.exec(text);
  if (!first) return text;
  const body = text.slice(first[0].length);
  const marker = `\n[media attached: ${first[1]}]`;
  const end = body.lastIndexOf(marker);
  if (end < 0) return text;
  const suffix = body.slice(end + marker.length).trim();
  const file = /^<file name="([^"\r\n]+)" mime="([^"\r\n]+)">\s*<<<EXTERNAL_UNTRUSTED_CONTENT id="([a-f0-9]+)">>>[\s\S]*<<<END_EXTERNAL_UNTRUSTED_CONTENT id="\3">>>\s*<\/file>$/.exec(suffix);
  if (!file || file[1] !== first[1].split('/').at(-1) || file[2] !== first[2]) return text;
  return body.slice(0, end);
}
