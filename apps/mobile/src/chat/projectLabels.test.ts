import { projectLabels, sessionProjectLabels } from './projectLabels';

const agent = { connectionId: 'office', agentId: 'codex' };
const project = (id: string, name = '周五开业') => ({ id, name, available: true, path: '/private/' + id });
const east = { ...agent, kind: 'direct' as const, project: project('east') };
const west = { ...east, project: project('west') };

it('numbers visible, distinct folders by identity before choices without a chat', () => {
  const input = [west, east, { ...west }];
  const choices = [project('a'), project('b', 'Spring'), west.project, east.project];
  const labels = sessionProjectLabels(agent, input, choices);
  expect(labels.size).toBe(4);
  expect(labels.get('east')?.text).toBe('周五开业 #1');
  expect(labels.get('west')?.text).toBe('周五开业 #2');
  expect(labels.get('a')?.text).toBe('周五开业 #3');
  expect(labels.get('b')?.text).toBe('Spring');
  expect(JSON.stringify([...labels.values()])).not.toMatch(/private|east|west/);
  expect(sessionProjectLabels(agent, input.reverse(), choices.reverse())).toEqual(labels);
});

it('keeps names private to one authorized scope and ignores duplicate sessions of the same folder', () => {
  const labels = sessionProjectLabels(agent, [
    east, east, { ...west, agentId: 'elsewhere' }, { ...west, connectionId: 'elsewhere' },
    { ...west, archived: true }, { ...west, kind: 'cron' },
  ]);
  expect([...labels.values()]).toEqual([{ text: '周五开业' }]);
  const shared = projectLabels(new Map([
    ['local-a', { name: 'Work  one' }], ['local-b', { name: 'work one' }],
    ['peer', { name: 'Work one · Studio' }],
  ]), new Set(['local-b']));
  expect(shared.get('local-b')?.ordinal).toBe(1);
  expect(shared.get('local-a')?.ordinal).toBe(2);
  expect(shared.get('peer')?.ordinal).toBeUndefined();
});
