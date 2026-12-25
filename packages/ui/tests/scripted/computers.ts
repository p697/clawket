// The computers of one page: how many there are, and what each of them has.
import type { AgentId, Source } from '@clawket/inbox';
import { type Scene, SCENES as SINGLE, sceneOf } from './scenes';
import type { SceneLanguage } from './words';

export interface Computer {
  id: string;
  kind: Source['kind'];
  scene: Scene;
}
/**
 * `two`: the day on two computers. One project is the same repository on both, another only has the same name.
 * `phone`: beside the day a 3.x connection that leaves reading to the old page.
 * `assistants`: nobody who writes code. `long`: more rows than a list draws at once, and older ones behind them.
 */
export const SCENES = [...SINGLE, 'two', 'phone', 'assistants', 'long'] as const;
export type SceneName = (typeof SCENES)[number];

const HOUR = 60 * 60_000;
const AWAY = ['claude-code:deploy', 'claude-code:logo', 'codex:birds', 'codex:week'];

/** The part of a scene that `keep` leaves, with the Agents that are still needed. */
function part(scene: Scene, keep: (key: string, agent: AgentId) => boolean, host: Partial<Scene['host']> = {}): Scene {
  const items = scene.items.filter(({ agent, key }) => keep(key, agent));
  const agents = scene.host.agents.filter(({ id }) => items.some(({ agent }) => agent === id));
  return { ...scene, items, host: { ...scene.host, agents, ...host } };
}

export function computersOf(name: SceneName, language: SceneLanguage, now = Date.now()): Computer[] {
  const single = SINGLE.find((one) => one === name);
  const day = sceneOf(single ?? 'day', language, now);
  const desk = (scene: Scene): Computer => ({ id: 'desk', kind: 'link', scene });
  if (name === 'two') {
    const notebook = part(day, (key) => AWAY.includes(key), { name: 'Notebook' });
    const items = notebook.items.map((item) => (item.place.kind === 'project' ? { ...item, place: { ...item.place, id: `${item.place.id}2` } } : item));
    return [desk(part(day, (key) => !AWAY.includes(key))), { id: 'notebook', kind: 'link', scene: { ...notebook, items } }];
  }
  if (name === 'phone') {
    const old = part(day, (_, agent) => agent === 'openclaw', { name: 'Gateway', can: {} });
    return [desk(part(day, (_, agent) => agent !== 'openclaw')), { id: 'gateway', kind: 'connection', scene: old }];
  }
  if (name === 'assistants') return [desk(part(day, (_, agent) => agent === 'openclaw'))];
  if (name === 'long') {
    const [first] = day.items;
    const more = Array.from({ length: 150 }, (_, index) => ({
      ...first!, key: `claude-code:more-${index}`, state: 'idle' as const, mine: false, unread: false, at: now - (30 + index * 5) * HOUR,
    }));
    const convs = Object.fromEntries(more.map((item) => [item.key, { ...day.convs[first!.key]!, key: item.key, item }]));
    return [desk({ ...day, items: [...day.items, ...more.slice(0, 90)], before: more.slice(90), convs: { ...day.convs, ...convs } })];
  }
  return [desk(day)];
}
