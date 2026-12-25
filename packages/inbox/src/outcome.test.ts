import { describe, expect, it } from 'vitest';
import { COMMANDS, type Command } from './commands';
import { unknownOutcome } from './outcome';
import { Refused } from './say';

describe('a command nobody can tell the outcome of', () => {
  it('counts a message as unsure and never says that another change was not made', () => {
    const said = (Object.keys(COMMANDS) as Command[]).map((name) => {
      try {
        return [name, unknownOutcome(name)] as const;
      } catch (error) {
        return [name, (error as Refused).why.say] as const;
      }
    });
    const unsure = said.filter(([, answer]) => typeof answer === 'object');
    expect(unsure).toEqual([['send', { to: 'unsure' }], ['create', { to: 'unsure' }]]);
    const offline = said.filter(([, answer]) => answer === 'error.offline').map(([name]) => name);
    expect(offline).toContain('conv');
    expect(offline.every((name) => COMMANDS[name].who === 'read')).toBe(true);
    const uncertain = said.filter(([, answer]) => answer === 'error.uncertain').map(([name]) => name);
    expect(uncertain).toEqual(expect.arrayContaining(['answer', 'stop', 'remove', 'act', 'retire']));
    expect(unsure.length + offline.length + uncertain.length).toBe(said.length);
  });
});
