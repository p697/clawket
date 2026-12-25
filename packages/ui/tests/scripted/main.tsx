// The page of the browser checks: the real one with a shell and a computer that are both scripted.
// `#{"scene":"day","language":"ar"}` in the address chooses what it starts with.
import type { Source } from '@clawket/inbox';
import { start } from '../../src/start';
import { type ScriptedHost, scriptedHost, type Setting } from './host';
import { SCENES, type SceneName, sceneOf } from './scenes';
import { type ScriptedSource, scriptedSource } from './source';
import { type SceneLanguage, WORDS } from './words';

declare global {
  interface Window {
    scripted: { host: ScriptedHost; source: ScriptedSource };
  }
}

const wanted = JSON.parse(decodeURIComponent(location.hash.slice(1)) || '{}') as Partial<Setting & { scene: SceneName; from: Source['kind'] }>;
const { scene = 'day', from, ...rest } = wanted;
if (!SCENES.includes(scene)) throw new Error(`No scene ${scene}`);
const setting: Setting = { kind: 'web', language: 'zh-Hans', scheme: 'light', textScale: 1, calm: false, insets: {}, ...rest };
const spoken = Object.hasOwn(WORDS, setting.language) ? (setting.language as SceneLanguage) : 'en';

const host = scriptedHost(setting);
const source = scriptedSource(sceneOf(scene, spoken), { kind: from });
window.scripted = { host, source };
void start(host, [source]);
