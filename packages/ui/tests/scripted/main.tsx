// The page of the browser checks: the real one with a shell and computers that are all scripted.
// `#{"scene":"day","language":"ar"}` in the address chooses what it starts with. `away`: the computers that
// say hello and are gone. `from`: another kind of source for the first one.
import { writeInvite } from '@clawket/link';
import type { Source } from '@clawket/inbox';
import { start } from '../../src/start';
import { type ScriptedHost, scriptedHost, type Setting } from './host';
import { computersOf, SCENES, type SceneName } from './computers';
import { type ScriptedSource, scriptedSource } from './source';
import { type SceneLanguage, WORDS } from './words';

declare global {
  interface Window {
    /** `source` is the first of `sources`. */
    scripted: { host: ScriptedHost; source: ScriptedSource; sources: ScriptedSource[]; sampleLink(): string };
  }
}

const wanted = JSON.parse(decodeURIComponent(location.hash.slice(1)) || '{}') as Partial<Setting & { scene: SceneName; from: Source['kind']; away: string[] }>;
const { scene = 'day', from, away = [], ...rest } = wanted;
if (!SCENES.includes(scene)) throw new Error(`No scene ${scene}`);
const setting: Setting = { kind: 'web', language: 'zh-Hans', scheme: 'light', textScale: 1, calm: false, insets: {}, ...rest };
const spoken = Object.hasOwn(WORDS, setting.language) ? (setting.language as SceneLanguage) : 'en';

const host = scriptedHost(setting);
const sources = computersOf(scene, spoken).map(({ id, kind, scene: own }, index) => scriptedSource(own, { id, kind: index ? kind : from ?? kind }));
window.scripted = {
  host, source: sources[0]!, sources,
  sampleLink: () => writeInvite({ pub: 'A'.repeat(43), room: 'A'.repeat(22), code: 'A'.repeat(22), relay: 'preview', near: [] }),
};
void start(host, sources).then(() => sources.filter(({ id }) => away.includes(id)).forEach((source) => source.fall()));
