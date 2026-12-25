/*
 * What a person wrote in a user row. Agents and their clients put context of their own around it, and
 * some rows hold nothing else. Every client words these rules once, here.
 */
import { formatMessageText, sanitizeDisplayText, stripCronEnvelope, stripGatewayPrefixes } from './message-display';
import type { Say } from './say';
import { isSystemPrompt } from './turn-model';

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

/** Clients may put hints of their own first. Only without them is it plain who wrote the rest. */
const peel = (raw: string): string =>
  raw
    .replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<artifact-content-authored-by-others\/>/g, '');

const COMMAND_PART = /<(command-(?:name|message|args)|skill-format)>([\s\S]*?)<\/\1>/g;

/**
 * A command typed in Claude Code, as it was typed. One that is a prompt, such as a skill, names its message first.
 * The others begin with their name and run in the client (`local`), and the Agent rarely gets to work on them.
 */
export function commandOf(raw: string): { text: string; local: boolean } | undefined {
  const first = /^\s*<command-(name|message)>/.exec(peel(raw))?.[1];
  if (!first) return undefined;
  const parts = new Map<string, string>();
  const rest = peel(raw).replace(COMMAND_PART, (_, tag: string, value: string) => {
    parts.set(tag, value.trim());
    return '';
  });
  const name = parts.get('command-name')?.replace(/^\//, '');
  // Words beside the tags are a person's, who may well write about such a row.
  if (!name || rest.trim()) return undefined;
  const args = parts.get('command-args');
  return { text: args ? `/${name} ${args}` : `/${name}`, local: first === 'name' };
}

const OTHER_CONVERSATION = /^\s*(?:<cross-session-message|Another Claude session sent)/;
const WAKE = /^\s*(?:<(?:task-notification|side-sessions-event|ci-monitor-event)|\[SYSTEM NOTIFICATION)/;
const STOPPED = /^\s*\[Request interrupted/;

/**
 * A user row nobody wrote: background work or another conversation woke the Agent. It only decides where a turn
 * begins, and only in a history whose source marks no `startsTurn`. OpenClaw's `[System]` prompts are not
 * among them, `turn-model.ts` makes them events.
 */
export function cue(raw: string): boolean {
  const text = peel(raw);
  return WAKE.test(text) || OTHER_CONVERSATION.test(text);
}

/** OpenClaw's own prompts to its Agent. Newer Gateways leave them out of the history. */
const HEARTBEAT_PROMPT =
  /^\s*(?:\[OpenClaw (?:heartbeat poll|exec completion|cron wake|session event)\]|Read HEARTBEAT\.md if it exists|Follow the heartbeat monitor scratch context|Run the following periodic tasks \(only those due)/;
export const isHeartbeatPrompt = (raw: string): boolean => HEARTBEAT_PROMPT.test(stripGatewayPrefixes(raw));

/** The Agent looked and found nothing to report. OpenClaw drops up to 300 characters beside the token too. */
export const isHeartbeatAcknowledgement = (text: string): boolean =>
  /^[\s*`]*HEARTBEAT_OK\b|\bHEARTBEAT_OK[\s*`.!]*$/.test(text) && text.trim().length <= 312;

/** Rows that a client or the Agent wrote as a whole, by how they begin. */
const CLIENT_ROW =
  /^\s*(?:<(?:local-command|user-prompt-submit-hook|environment_context|user_instructions|turn_aborted|bash-stdout|bash-stderr)|Caveat: The messages below|This session is being continued from a previous|The summarized conversation included |Stop hook feedback|OpenClaw runtime context)/;

/** What the person said, without what the clients of every Agent put around it. Empty when nobody spoke. */
export function spoken(raw: string): string {
  const command = commandOf(raw);
  if (command) return command.local ? '' : command.text;
  const text = stripCronEnvelope(sanitizeUserMessageText(peel(raw)));
  if (cue(text) || STOPPED.test(text) || CLIENT_ROW.test(text)) return '';
  if (isHeartbeatPrompt(text) || isSystemPrompt({ role: 'user', text })) return '';
  return text
    .replace(
      /<(artifact-view-context|environment_context|user_instructions|ide_[a-z_]+|codex_internal_context)\b[^>]*>[\s\S]*?<\/\1>/g,
      '',
    )
    .replace(/<bash-input>([\s\S]*?)<\/bash-input>/g, '! $1')
    .replace(/<pasted_content[^>]*>\n?/g, '')
    .replace(/\n?<\/pasted_content>/g, '')
    .replace(/^\(The JSON line above is this viewer's[\s\S]*?\)$/gm, '')
    .replace(/\[Image #\d+\]/g, '')
    .replace(/^\s*# (?:Files|Context) (?:mentioned|from)[\s\S]*?## My request for Codex:\s*/i, '')
    .trim();
}

/** A scheduled Codex task wraps its result. Only the message inside is meant for people. */
const HEARTBEAT_RESULT = /<heartbeat>[\s\S]*?<\/heartbeat>/g;
const messageOf = (result: string): string => /<message>([\s\S]*?)<\/message>/.exec(result)?.[1]!.trim() ?? '';

/** What an Agent says to the reader. Empty when it is only for clients. */
export const reply = (raw: string): string => sanitizeDisplayText(raw.replace(HEARTBEAT_RESULT, messageOf));

/** What a row without words of its own says about its turn. */
export function note(role: string, raw: string): Say | undefined {
  if (role === 'assistant') {
    const results = raw.match(HEARTBEAT_RESULT);
    return results?.every((result) => !messageOf(result)) ? { say: 'note.nothingToSay' } : undefined;
  }
  const text = peel(raw);
  if (STOPPED.test(text)) return { say: 'note.stopped' };
  return OTHER_CONVERSATION.test(text) ? { say: 'note.otherConversation' } : undefined;
}
