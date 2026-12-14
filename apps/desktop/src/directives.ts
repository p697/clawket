// Codex Desktop writes whole-line app directives such as
// `::browser-complete{title="…"}` that only its own UI turns into cards.
// They are not prose: drop them outside code fences, including the unfinished
// last line of a streaming reply. Mobile keeps the same rule in
// apps/mobile/src/utils/chat-message.ts.
const complete = /^ {0,3}::[a-z][a-z0-9-]*(?:\[[^\]\n]*\])?\{[^\n]*\}[ \t]*$/;
const unfinished = /^ {0,3}::(?:[a-z][a-z0-9-]*(?:\[[^\]\n]*\]?)?(?:\{[^}\n]*)?)?$/;
const fenceMark = /^ {0,3}(`{3,}|~{3,})/;

export function withoutAppDirectives(text: string) {
  if (!text.includes('::')) return text;
  const lines = text.split('\n');
  const kept: string[] = [];
  let fence = '';
  let removed = false;
  lines.forEach((raw, index) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const mark = fenceMark.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && !line.trim().slice(mark.length).trim())
        fence = '';
    } else if (mark) {
      fence = mark;
    } else if (complete.test(line) || (index === lines.length - 1 && unfinished.test(line))) {
      removed = true;
      return;
    }
    kept.push(raw);
  });
  return removed ? kept.join('\n').replace(/^(?:[ \t]*\r?\n)+/, '').replace(/(?:\r?\n[ \t]*)+$/, '') : text;
}
