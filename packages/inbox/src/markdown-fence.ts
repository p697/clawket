// Backtick info strings cannot contain backticks. A closing fence uses
// the same mark, at least the opening length, and no trailing content.
export function nextFence(current: string, mark: string, rest: string): string {
  if (current) return mark.startsWith(current) && !rest.trim() ? '' : current;
  return mark[0] === '`' && rest.includes('`') ? '' : mark;
}
