type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * OpenClaw can record a call through its generic `tool_call` tool, naming the
 * real tool in `args.id` and passing its arguments in `args.args` (see
 * the phone's `cron-run-content.ts`). Names, icons and summaries read the real tool; the
 * detail sheet keeps the raw input.
 */
export function unwrapToolCall(name: string, args?: string): { name: string; args?: string } {
  if (name.trim().toLowerCase() !== 'tool_call' || !args?.trim()) return { name, args };
  try {
    const parsed: unknown = JSON.parse(args);
    if (parsed && typeof parsed === 'object') {
      const record = parsed as { id?: unknown; args?: unknown };
      if (typeof record.id === 'string' && record.id.trim()) {
        return { name: record.id.trim(), args: record.args === undefined ? undefined : JSON.stringify(record.args) };
      }
    }
  } catch { /* A malformed wrapper stays as recorded. */ }
  return { name, args };
}

/** What a tool call does, for icons and the activity summary; `other` covers everything unrecognized. */
export type ToolCategory = 'command' | 'read' | 'edit' | 'search' | 'web' | 'memory' | 'schedule' | 'message' | 'other';

/** Classifies a tool by name across OpenClaw, Hermes, Codex, Claude Code and MCP naming. */
export function toolCategory(name: string): ToolCategory {
  const key = name.replace(/^mcp__.+?__/, '').toLowerCase();
  if (/^(exec|bash|shell|terminal|run_command|local_shell)$/.test(key)) return 'command';
  if (/^(read|read_file|view_image|notebookread)$/.test(key)) return 'read';
  if (/^(write|edit|multiedit|write_file|edit_file|apply_patch|patch|notebookedit)$/.test(key)) return 'edit';
  if (/^(glob|grep|ls|list_directory|file_search|search_files)$/.test(key) || key.includes('search')) return 'search';
  if (key.includes('memory')) return 'memory';
  if (/browser|web_fetch|webfetch|fetch_url/.test(key)) return 'web';
  if (/cron|schedule/.test(key)) return 'schedule';
  if (/message|send/.test(key)) return 'message';
  return 'other';
}

/**
 * Codex reports a command as the shell invocation that ran it
 * (`/bin/zsh -lc "git status"`), so every row would start alike. Summaries
 * name the command itself; the detail sheet keeps the raw input.
 */
export function unwrapShellCommand(command: string): string {
  const match = /^(?:\/usr)?(?:\/bin\/)?(?:ba|z)?sh\s+-l?c\s+(?:(["'])([\s\S]*)\1|([^\s"']+))\s*$/.exec(command.trim());
  if (!match) return command;
  const [, quote, inner, bare] = match;
  // A one-word command needs no quotes: `/bin/zsh -lc pwd`.
  if (bare !== undefined) return bare;
  return quote === '"' ? inner!.replace(/\\(["\\$`])/g, '$1') : inner!.replace(/'\\''/g, "'");
}

/** Longest plain-text preview a step shows as its target. */
const RAW_PREVIEW_LIMIT = 160;

/**
 * Hermes previews a call's input as plain text (the command, the path)
 * rather than JSON: that line is the step's target.
 */
function rawPreview(name: string, raw: string): string | undefined {
  let line = raw.replace(/\s+/g, ' ').trim();
  if (!line || /^[[{]/.test(line)) return undefined;
  if (toolCategory(name) === 'command') line = unwrapShellCommand(line);
  line = line.replace(/^\/Users\/[^/]+\//, '~/').replace(/^\/home\/[^/]+\//, '~/');
  return line.length > RAW_PREVIEW_LIMIT ? `${line.slice(0, RAW_PREVIEW_LIMIT - 1)}…` : line;
}

export function resolveToolDetail(name: string, args?: unknown): string | undefined {
  if (typeof args === 'string') {
    const raw = args;
    try { args = JSON.parse(raw); } catch { return rawPreview(name, raw); }
  }
  if (!args || typeof args !== 'object') return undefined;
  const a = args as Record<string, unknown>;
  const lowerName = name.toLowerCase();

  let detail: string | undefined;
  if (lowerName === 'exec' || lowerName === 'bash') {
    detail = typeof a.command === 'string' ? a.command : typeof a.cmd === 'string' ? a.cmd : undefined;
  } else if (lowerName === 'read' || lowerName === 'write' || lowerName === 'edit') {
    detail = typeof a.path === 'string'
      ? a.path
      : typeof a.file_path === 'string'
        ? a.file_path
        : undefined;
  } else if (lowerName === 'web_search') {
    detail = typeof a.query === 'string' ? a.query : undefined;
  } else if (lowerName === 'web_fetch') {
    detail = typeof a.url === 'string' ? a.url : undefined;
  } else if (lowerName === 'browser' || lowerName === 'message') {
    detail = typeof a.action === 'string' ? a.action : undefined;
  } else if (toolCategory(name) === 'search') {
    // Grep, Glob and their kin name what they look for in `pattern`.
    for (const key of ['pattern', 'query', 'path']) {
      if (typeof a[key] === 'string') {
        detail = a[key] as string;
        break;
      }
    }
  } else {
    for (const key of ['path', 'file_path', 'command', 'query', 'url', 'action', 'name']) {
      if (typeof a[key] === 'string') {
        detail = a[key] as string;
        break;
      }
    }
  }

  if (!detail) return undefined;
  if (toolCategory(name) === 'command') detail = unwrapShellCommand(detail);
  return detail
    .replace(/^\/Users\/[^/]+\//, '~/')
    .replace(/^\/home\/[^/]+\//, '~/');
}

/** Steps that ask the user something and wait for the answer (Claude Code AskUserQuestion). */
export function isQuestionTool(name: string): boolean {
  return name.replace(/^mcp__.+?__/, '').toLowerCase() === 'askuserquestion';
}

/**
 * What a question step asked and what the user answered: the first question
 * of its input and the matching `"question"="answer"` pair of its result.
 * Undefined for any other tool.
 */
export function resolveQuestionExchange(name: string, args?: unknown, result?: string): { question?: string; answer?: string } | undefined {
  if (!isQuestionTool(name)) return undefined;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { args = undefined; }
  }
  const questions = args && typeof args === 'object' ? (args as { questions?: unknown }).questions : undefined;
  const first = Array.isArray(questions) ? questions[0] as { question?: unknown } | undefined : undefined;
  const question = typeof first?.question === 'string' ? first.question.replace(/\s+/g, ' ').trim() || undefined : undefined;
  let answer: string | undefined;
  for (const match of (result ?? '').matchAll(/"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g)) {
    if (!question || match[1]!.replace(/\s+/g, ' ').trim() === question) {
      answer = match[2]!.trim() || undefined;
      break;
    }
  }
  return { question, answer };
}

/** Input keys an Agent fills with what one call is for, in order of preference. */
const TOOL_TITLE_KEYS = ['title', 'description', 'summary'] as const;
const TOOL_TITLE_LIMIT = 120;

/**
 * What the Agent says one call is for, when its input carries it: Codex's
 * `js` cells name a `title`, Claude Code's Bash and Agent calls a
 * `description`. One line, or absent, so the tool's own name stays the label.
 */
export function resolveToolTitle(args?: unknown): string | undefined {
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { return undefined; }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined;
  const record = args as Record<string, unknown>;
  for (const key of TOOL_TITLE_KEYS) {
    const value = record[key];
    if (typeof value !== 'string') continue;
    const line = value.replace(/\s+/g, ' ').trim();
    if (line) return line.length > TOOL_TITLE_LIMIT ? `${line.slice(0, TOOL_TITLE_LIMIT - 1)}…` : line;
  }
  return undefined;
}

function withTrimmedDetail(base: string, detail?: string): string {
  if (!detail) return base;
  const clipped = detail.length > 60 ? `${detail.slice(0, 57)}...` : detail;
  return `${base} ${clipped}`;
}

export function formatToolDisplayName(name: string, t?: Translate): string {
  const plain = name.replace(/_/g, ' ');
  if (!t) return plain;
  const localName = name.replace(/^mcp__.+?__/, '');
  const lower = localName.toLowerCase();
  if (lower === 'session_status') return t('Session status', { ns: 'chat' });
  // Backends name the same tools differently (Hermes `terminal` and `patch`, Claude Code `WebFetch`).
  if (/^(exec|bash|shell|terminal|run_command|local_shell)$/.test(lower)) return t('Command', { ns: 'chat' });
  if (lower === 'read' || lower === 'read_file') return t('Read file', { ns: 'chat' });
  if (/^(write|edit|multiedit|apply_patch|patch|write_file|edit_file)$/.test(lower)) return t('Write file', { ns: 'chat' });
  if (lower === 'web_search' || lower === 'websearch') return t('Web Search', { ns: 'chat' });
  if (lower === 'web_fetch' || lower === 'webfetch') return t('Web Fetch', { ns: 'chat' });
  if (lower === 'browser') return t('Browse', { ns: 'chat' });
  if (lower === 'message') return t('Message', { ns: 'chat' });
  // Claude Code and Codex steps that talk to the user or keep their plan.
  if (lower === 'askuserquestion') return t('Question for you', { ns: 'chat' });
  if (lower === 'todowrite' || lower === 'update_plan') return t('Plan', { ns: 'chat' });
  if (lower === 'exitplanmode') return t('Plan for approval', { ns: 'chat' });
  return localName.replace(/_+/g, ' ').trim();
}

/**
 * Map a tool name to a short human-readable activity phrase for the header.
 * Returns a localized label like "Running command" or "Reading file".
 */
export function formatToolActivity(
  name: string,
  t: Translate,
): string {
  const lower = name.toLowerCase();
  if (lower === 'web_search') return t('Searching web', { ns: 'chat' });
  if (lower === 'web_fetch') return t('Web fetching', { ns: 'chat' });
  if (lower === 'browser') return t('Browsing', { ns: 'chat' });
  if (lower === 'message') return t('Messaging', { ns: 'chat' });
  if (lower === 'askuserquestion') return t('Asking you a question', { ns: 'chat' });
  if (lower === 'todowrite' || lower === 'update_plan') return t('Updating the plan', { ns: 'chat' });
  if (lower === 'exitplanmode') return t('Presenting a plan', { ns: 'chat' });
  // Backends name the same step differently (Hermes runs commands as `terminal`).
  switch (toolCategory(name)) {
    case 'command': return t('Running command', { ns: 'chat' });
    case 'read': return t('Reading file', { ns: 'chat' });
    case 'edit': return t('Writing file', { ns: 'chat' });
    default: return t('Using {{toolName}}', { ns: 'chat', toolName: name });
  }
}

/** Strip status wrapper (Running/Failed/Completed) from a tool summary. */
export function stripToolStatusPrefix(summary: string, t?: Translate): string {
  const trimmed = summary.trim();
  // Always try English prefixes first (legacy/cached summaries)
  const englishStripped = trimmed.replace(/^(Running|Failed|Completed)\s+/i, '');
  if (englishStripped !== trimmed) return englishStripped;
  if (!t) return trimmed;
  // Try stripping localized status wrappers by rendering a placeholder
  // through the template and removing the surrounding text.
  const placeholder = '\x00';
  const localizedWrappers = [
    t('Running {{name}}', { ns: 'chat', name: placeholder }),
    t('Failed {{name}}', { ns: 'chat', name: placeholder }),
    t('Completed {{name}}', { ns: 'chat', name: placeholder }),
  ];
  for (const wrapped of localizedWrappers) {
    const idx = wrapped.indexOf(placeholder);
    if (idx < 0) continue;
    const before = wrapped.slice(0, idx);
    const after = wrapped.slice(idx + placeholder.length);
    const matchesBefore = !before || trimmed.startsWith(before);
    const matchesAfter = !after || trimmed.endsWith(after);
    if (matchesBefore && matchesAfter) {
      const start = before.length;
      const end = after ? trimmed.length - after.length : trimmed.length;
      if (start < end) return trimmed.slice(start, end).trim();
    }
  }
  return trimmed;
}

/**
 * Format a one-line tool summary for display.
 */
export function formatToolOneLiner(name: string, args?: unknown): string {
  return withTrimmedDetail(formatToolDisplayName(name), resolveToolDetail(name, args));
}

/** Format a one-line tool summary with localized known tool labels. */
export function formatToolOneLinerLocalized(name: string, args: unknown, t: Translate): string {
  return withTrimmedDetail(formatToolDisplayName(name, t), resolveToolDetail(name, args));
}
