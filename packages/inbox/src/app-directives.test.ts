import { describe, expect, it } from 'vitest';
import { stripAppDirectives } from './app-directives';

describe('stripAppDirectives', () => {
  it('drops whole-line directives, including an unfinished streaming tail', () => {
    expect(stripAppDirectives('::browser-complete{title="Verified desktop onboarding screen"}')).toBe('');
    expect(stripAppDirectives('完成\n\n::git-commit{cwd="/repo"}\n')).toBe('完成');
    expect(stripAppDirectives('完成\r\n::code-comment[note]{file="a.ts"}\r\n')).toBe('完成');
    expect(stripAppDirectives('正在核对\n\n::browser-complete{title="Veri')).toBe('正在核对');
    expect(stripAppDirectives('::')).toBe('');
  });

  it('keeps directive-like text in code fences, inline and mid-text', () => {
    const fenced = '```css\n::before{content:""}\n```';
    expect(stripAppDirectives(fenced)).toBe(fenced);
    expect(stripAppDirectives('```example```\n::done{}')).toBe('```example```');
    const tilde = '~~~~\n::a{}\n~~~\n::b{}\n~~~~';
    expect(stripAppDirectives(tilde)).toBe(tilde);
    expect(stripAppDirectives('use `::after{}` here')).toBe('use `::after{}` here');
    expect(stripAppDirectives('std::vector{1}')).toBe('std::vector{1}');
    expect(stripAppDirectives('::Note{x}\nmore')).toBe('::Note{x}\nmore');
  });
});
