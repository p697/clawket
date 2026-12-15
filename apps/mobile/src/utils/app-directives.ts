// Codex Desktop writes whole-line app directives such as
// `::browser-complete{title="…"}` that only its own UI turns into cards.
// They are not prose: drop them outside code fences, including the unfinished
// last line of a streaming reply. Shared with the desktop and web client
// (root AGENTS.md, Cross-Client Consistency Rule): keep this file free of
// React Native, i18n and DOM imports.
const COMPLETE_APP_DIRECTIVE = /^ {0,3}::[a-z][a-z0-9-]*(?:\[[^\]\n]*\])?\{[^\n]*\}[ \t]*$/;
const UNFINISHED_APP_DIRECTIVE = /^ {0,3}::(?:[a-z][a-z0-9-]*(?:\[[^\]\n]*\]?)?(?:\{[^}\n]*)?)?$/;
const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})/;

export function stripAppDirectives(text: string): string {
  if (!text.includes('::')) return text;
  const lines = text.split('\n');
  const kept: string[] = [];
  let fence = '';
  let removed = false;
  lines.forEach((raw, index) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const mark = CODE_FENCE.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && !line.trim().slice(mark.length).trim()) fence = '';
    } else if (mark) {
      fence = mark;
    } else if (COMPLETE_APP_DIRECTIVE.test(line) || (index === lines.length - 1 && UNFINISHED_APP_DIRECTIVE.test(line))) {
      removed = true;
      return;
    }
    kept.push(raw);
  });
  return removed ? kept.join('\n').replace(/^(?:[ \t]*\r?\n)+/, '').replace(/(?:\r?\n[ \t]*)+$/, '') : text;
}
