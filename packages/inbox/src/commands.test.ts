import { describe, expect, it } from 'vitest';
import { COMMANDS, isCommand, type Command } from './commands';

const names = Object.keys(COMMANDS) as Command[];
const having = (test: (name: Command) => boolean) => names.filter(test).sort();

describe('the command table', () => {
  it('has a rule for every command', () => {
    expect(names).toHaveLength(42);
    expect(names.every((name) => ['read', 'write', 'owner'].includes(COMMANDS[name].who))).toBe(true);
  });

  it('answers a repeat of every command that carries a nonce of its own', () => {
    expect(having((name) => COMMANDS[name].once === true)).toEqual(['act', 'answer', 'create', 'send']);
  });

  it('keeps the computer itself to its owner', () => {
    expect(having((name) => COMMANDS[name].who === 'owner')).toEqual([
      'act',
      'away',
      'device',
      'diagnose',
      'invite',
      'lan',
      'pair',
      'presence',
      'retire',
      'setup',
      'show',
    ]);
  });

  it('lets a view-only device read, mark and leave, and nothing else', () => {
    expect(having((name) => COMMANDS[name].who === 'read')).toEqual([
      'conv',
      'fate',
      'find',
      'leave',
      'list',
      'mark',
      'models',
      'more',
      'projects',
      'push',
      'push/test',
      'quota',
      'skills',
    ]);
  });

  it('offers `more` and `leave` only over a link', () => {
    expect(having((name) => COMMANDS[name].link === true)).toEqual(['leave', 'more']);
  });

  it('knows a command by its own name only', () => {
    expect(names.every(isCommand)).toBe(true);
    expect(['', 'constructor', '__proto__', 'toString', 'Send', 'note'].some(isCommand)).toBe(false);
  });
});
