import { expect, it } from 'vitest';
import { replyTo } from '../scripted/replies';
import { sceneOf } from '../scripted/scenes';
import { type SceneLanguage, WORDS } from '../scripted/words';

it.each(Object.keys(WORDS) as SceneLanguage[])('answers each offline topic separately in %s', (language) => {
  const reply = replyTo(language);
  const { items } = sceneOf('day', language);
  const lines = items.map(item => reply(item, ''));
  expect(lines.every(text => !!text.trim())).toBe(true);
  expect(new Set(lines).size).toBe(items.length);
  const home = items.find(item => item.key === 'claude-code:home')!;
  expect(reply(home, '')).toBe(WORDS[language].answer);
  const task = { ...home, key: 'codex:created' };
  expect(reply(task, 'example')).toContain(WORDS[language].places.cafe);
  expect(reply(task, '菜单')).not.toBe(WORDS[language].answer);
  const route = items.find(item => item.key === 'codex:route')!;
  expect(reply(route, 'mountain')).not.toBe(reply(route, 'east'));
});
