import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { temporaryHome } from '../test/home';
import { Projects } from './projects';

it('leaves device chats out of the project catalog without dropping similarly named projects', () => {
  const user = realpathSync.native(temporaryHome());
  const projects = new Projects(user, join(user, 'loose'));
  expect(projects.of(join(user, 'loose', 'session'))).toBeUndefined();
  expect(projects.of(join(user, 'Clawket', 'Chats'))).toBeUndefined();
  expect(projects.of(join(user, 'Clawket', 'ChatsApp'))?.name).toBe('ChatsApp');
  expect(projects.of('relative')).toBeUndefined();
});

it('groups linked Git worktrees only with matching evidence in both directions', () => {
  const user = realpathSync.native(temporaryHome());
  const root = join(user, 'one');
  const registration = join(root, '.git', 'worktrees', 'two');
  const work = join(user, 'two');
  mkdirSync(work);
  mkdirSync(registration, { recursive: true });
  writeFileSync(join(work, '.git'), 'gitdir: ' + registration);
  expect(new Projects(user, join(user, 'loose')).of(work)?.root).toBe(work);
  writeFileSync(join(registration, 'gitdir'), join(work, '.git'));
  const projects = new Projects(user, join(user, 'loose'));
  expect(projects.of(work)).toEqual(projects.of(root));
});
