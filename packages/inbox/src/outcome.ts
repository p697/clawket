import { COMMANDS, type Command, type Result } from './commands';
import { Refused } from './say';

/**
 * What a source answers when a command was written and nobody can tell what became of it: the code `failed`, a
 * lost connection, a time that ran out. A message then counts as one that may not have arrived, and any other
 * change is refused with the one code that does not mean "not done". Reading again does no harm.
 */
export function unknownOutcome<C extends Command>(name: C): Result<C>;
export function unknownOutcome(name: Command): Result<'send'> {
  if (name === 'send' || name === 'create') return { to: 'unsure' };
  throw new Refused({ say: COMMANDS[name].who === 'read' ? 'error.offline' : 'error.uncertain' });
}
