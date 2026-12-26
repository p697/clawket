// A separate entry. Importing this module neither contacts an Agent nor starts an engine.
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { LinkAgent, LinkAuthority, LinkMoves, LinkJoin, LinkJoined, LinkOffer } from '@clawket/bridge-runtime';
import type { SavedPairing } from './engine-control.js';
import { startLocalEngine, openUrl, pairingFingerprint } from '@clawket/engine';
import {
  archiveEngine, attach, attachOrStart, bridgeLink, engineHome, engineMode, gatewayOrigin, setEngineMode, stopManagedEngine, VERSION, type Client,
} from '@clawket/engine/client';
import qrcodeTerminal from 'qrcode-terminal';
import { readCliVersion } from './metadata.js';
import { launchDetached, spawnLogged } from './remote-update.js';

const logPath = () => join(engineHome(), 'engine.log');
const entry = () => realpathSync(process.argv[1]);
const relay = { origin: 'https://link.clawket.ai', as: 'production' as const };

function launch(after?: string): void {
  launchDetached(process.execPath, [entry(), 'engine', 'run', '--service', ...(after ? ['--after', after] : [])], logPath());
}

async function connect(after?: string): Promise<Client> {
  if (engineMode() === 'off') throw new Error('The engine is disabled. Run clawket engine on to enable it.');
  if (engineMode() !== 'on') setEngineMode('on');
  return attachOrStart({ version: VERSION, start: () => launch(after) });
}

async function run(args: string[]): Promise<void> {
  const service = args[0] === '--service';
  const relaunch = process.platform === 'win32' && args.at(-1) === '--relaunch';
  const rest = args.slice(service ? 1 : 0, relaunch ? -1 : undefined);
  const after = rest[1];
  if (rest.length && (rest.length !== 2 || rest[0] !== '--after' || !/^[a-f0-9]{32}$/.test(after))) throw usage();
  if (service && engineMode() !== 'on') return;
  if (engineMode() === 'off') throw new Error('The engine is disabled. Run clawket engine on first.');
  if (relaunch) {
    spawnLogged(process.execPath, [entry(), 'engine', 'run', ...args.slice(0, -1)], process.env, undefined, logPath());
    return;
  }
  const engine = await startLocalEngine({
    by: service ? 'service' : 'terminal', version: readCliVersion(), relay, after,
    log: ({ agent, command }) => console.error(new Date().toISOString(), agent ?? 'engine', command, 'failed'),
  });
  if (!engine) return;
  console.log(new Date().toISOString(), 'Clawket engine', engine.info.version, 'running');
  const stop = () => { void engine.stop(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try { await engine.ended; } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

const invitation = (client: Client) => client.ask('invite', { write: true, scope: 'all' });

/** An old pairing must never start the engine or depend on its availability. */
export async function existingLink() {
  if (engineMode() === 'off') return null;
  const client = await attach();
  try { return client ? await invitation(client) : null; }
  finally { client?.close(); }
}

const usage = () => new Error('Invalid engine command or arguments. Run clawket --help.');
const plain = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');

export async function command(name: string, argv: string[]): Promise<void> {
  const json = argv.includes('--json');
  const args = argv.filter(arg => arg !== '--json');
  const [action, value] = args;
  const reply = (data: object, message: string) => console.log(json ? JSON.stringify({ ok: true, ...data }, null, 2) : message);
  if (name === 'engine') {
    if (action === 'run' && !json) return run(args.slice(1));
    if (args.length === 1 && action === 'logs') {
      let lines: string[] = [];
      try { lines = readFileSync(logPath(), 'utf8').trim().split(/\r?\n/).slice(-100).map(plain); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      return reply({ lines }, lines.join('\n') || 'No engine logs.');
    }
    if (args.length === 1 && action === 'status') {
      const client = await attach();
      try {
        const mode = engineMode();
        return reply({ mode, running: !!client, version: client?.info.version, by: client?.info.by },
          client ? 'Clawket engine ' + client.info.version + ' running (' + client.info.by + ')' : 'Clawket engine ' + mode + ', not running.');
      } finally { client?.close(); }
    }
    if (action === 'reset' && (args.length !== 2 || value !== '--yes')) {
      throw new Error('Run clawket engine reset --yes to stop the engine and archive its settings and linked devices.');
    }
    if (action === 'reset' || (args.length === 1 && ['stop', 'off'].includes(action))) {
      setEngineMode(action === 'stop' && engineMode() !== 'off' ? 'stopped' : 'off');
      const { turns } = await stopManagedEngine();
      if (action === 'reset') {
        const backup = await archiveEngine();
        return reply({ backup, turns }, 'Engine disabled. Previous settings and devices saved in ' + backup);
      }
      return reply({ turns }, 'Engine stopped. Interrupted turns: ' + turns);
    }
    if (args.length === 1 && ['start', 'on', 'restart'].includes(action)) {
      if (action === 'on') setEngineMode('on');
      if (engineMode() === 'off') throw new Error('The engine is disabled. Run clawket engine on first.');
      const { after, turns } = action === 'restart' ? await stopManagedEngine(undefined, true) : { turns: 0, after: undefined };
      const client = await connect(after);
      client.close();
      return reply({ version: client.info.version, turns }, 'Clawket engine ' + client.info.version + ' running. Interrupted turns: ' + turns);
    }
    if (args.length === 2 && (action === 'lan' || action === 'away') && (value === 'on' || value === 'off')) {
      const client = await connect();
      try {
        const host = await client.ask(action, { on: value === 'on' });
        return reply({ [action]: host[action] }, action + ': ' + (host[action]?.on ? 'on' : 'off'));
      } finally { client.close(); }
    }
    throw usage();
  }

  if (name === 'link' && args.length) {
    const list = action === 'devices' && args.length === 1;
    if (!list && (!['allow', 'readonly', 'remove'].includes(action) || args.length !== 2 || !value || value.startsWith('-'))) throw usage();
    const client = await connect();
    try {
      if (list) {
        const { devices } = await client.ask('setup', {});
        return reply({ devices }, devices.map(d => [d.id, d.write ? 'write' : 'read only', plain(d.name)].join('  ')).join('\n') || 'No linked devices.');
      }
      if (action === 'allow') {
        try {
          await client.ask('pair', { id: value, yes: true });
          return reply({ id: value }, 'Device request approved.');
        } catch (error) {
          // No outstanding request means the owner wants to change only read/write access.
          if ((error as { why?: { say?: string } })?.why?.say !== 'error.pairExpired') throw error;
        }
      }
      await client.ask('device', { id: value, ...(action === 'remove' ? { remove: true } : { write: action === 'allow' }) });
      return reply({ id: value }, 'Device updated.');
    } finally { client.close(); }
  }
  if ((name !== 'link' && name !== 'open') || args.length) throw usage();
  const client = await connect();
  try {
    const link = await invitation(client);
    if (name === 'open') {
      if (!/^https:\/\/web\.clawket\.ai\/link#1\.[a-zA-Z0-9_-]+$/.test(link.url) || !await openUrl(link.url)) {
        throw new Error('Could not open the browser. Run clawket link for a code.');
      }
      return reply({}, 'Opened Clawket in your browser.');
    }
    if (!json) qrcodeTerminal.generate(link.url, { small: true });
    return reply({ link }, link.url + '\nThis code expires in five minutes.');
  } finally { client.close(); }
}

let starting: Promise<void> | undefined;

/** First contact is cheap. A slow startup returns not_ready and the same phone can safely try again. */
export async function upgrade(
  agent: LinkAgent, saved: SavedPairing, phone?: LinkJoin, authority?: LinkAuthority, moves?: LinkMoves,
): Promise<LinkOffer | LinkJoined> {
  if (engineMode() === 'off') return { ok: false, reason: 'disabled' };
  const kind = saved.relay ? 'relay' : 'direct';
  const fp = pairingFingerprint(agent, kind, saved.relay?.gatewayId ?? saved.token ?? '');
  if (!fp || (agent === 'openclaw' && !authority)) return { ok: false, reason: 'unavailable' };
  const endpoint = gatewayOrigin(agent, saved.endpoint);
  if ((agent === 'openclaw' || agent === 'hermes') && !endpoint) return { ok: false, reason: 'limited' };
  const scoped = agent === 'pi' || ((agent === 'codex' || agent === 'claude-code') && !saved.device);
  if (scoped && !saved.project) return { ok: false, reason: 'limited' };
  const result = await bridgeLink({
    agent, fp, moves, endpoint, write: authority?.write ?? true, approve: authority?.approve,
    ...(scoped && { project: saved.project }),
  }, phone);
  if (!phone && 'ok' in result && !result.ok && result.reason === 'not_ready') {
    starting ??= connect().then(client => client.close()).catch(() => {}).finally(() => { starting = undefined; });
  }
  return result;
}

export const wantsService = (): boolean => engineMode() === 'on';

export async function watchEngine(): Promise<boolean> {
  if (engineMode() !== 'on') return false;
  const client = await connect();
  client.close();
  return true;
}

/** General lifecycle commands leave the desktop app and its work alone. */
export async function stopServiceEngine(): Promise<void> {
  const client = await attach();
  if (!client) return;
  client.close();
  if (client.info.by !== 'desktop') await stopManagedEngine();
}
