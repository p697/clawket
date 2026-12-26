import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { LinkAgent, LinkUpgradeControl } from '@clawket/bridge-runtime';

/**
 * Build value of the 4.0 engine (docs/4.0/unified-architecture.md, section 21). `build-bundle.mjs`
 * writes it in, so nothing on a user's computer can change it, and `verify-package.mjs` reads this
 * line back from the bundle and refuses to package anything but "0".
 */
const CLAWKET_ENGINE = process.env.CLAWKET_ENGINE;

const ENGINE_COMMANDS = ['link', 'engine', 'open'];

/** With the engine off, its commands answer without reading state or starting anything. */
export function refuseEngineCommand(command: string): void {
  if (CLAWKET_ENGINE !== '1' && ENGINE_COMMANDS.includes(command)) {
    throw new Error(`clawket ${command} is not available in this version.`);
  }
}

export const engineEnabled = CLAWKET_ENGINE === '1';

/** Keep the second entry out of the 3.x path, including when it failed to install or load. */
export const loadEngine = (): Promise<typeof import('./engine.js')> => import(new URL('./engine.js', import.meta.url).href);

export type SavedPairing = {
  project?: string;
  endpoint?: string;
  device?: boolean;
  token?: string;
  relay?: { gatewayId: string; registryUrl?: string };
};

/** Only a computer with the feature compiled in can offer an upgrade. Keep 3.x working if engine.js is missing. */
export function linkControl(agent: LinkAgent, current: () => SavedPairing, preview = false): LinkUpgradeControl | undefined {
  if (!engineEnabled || preview) return;
  return {
    available() {
      const home = process.env.CLAWKET_ENGINE_HOME || join(homedir(), '.clawket', 'engine');
      if (existsSync(join(home, 'off')) || !existsSync(new URL('./engine.js', import.meta.url))) return false;
      try { return !current().relay?.registryUrl?.includes('preview'); } catch { return false; }
    },
    async upgrade(phone, authority, moves) {
      return (await loadEngine()).upgrade(agent, current(), phone, authority, moves);
    },
  };
}
