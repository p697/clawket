import { linkControl } from './engine-control.js';
import { canonicalizeOfficialRelayUrl, migrateOfficialRelayConfig, officialRelayEndpoints } from '@clawket/bridge-core';
import { DshRelay, DshServer, DshService, inspectDshInstallation, DSH_AUTOMATIC_COMMAND, type DshRelayConfig } from '@clawket/bridge-runtime';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
import { homedir, networkInterfaces } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import QRCode from 'qrcode';
import { inviteAgent, registerAgent } from './agent-pairing.js';
import { forgetAutostart, rememberAutostart, restoreSearchPath } from './autostart-list.js';
import { chatPairingText, forChat, pairingText } from './pairing-text.js';
import { reportStartupFailure } from './agent-startup.js';
import { dshControl, startDshBackground } from './deepseek-harness-lifecycle.js';
import { deviceChatsRoot } from './device-chats.js';
import { defaultDeviceConnectionName } from './device-connection-name.js';
import { readCliVersion } from './metadata.js';
import { handleAgentDiagnostics } from './operations.js';
import { ownerLockBlocksStart } from './owner-lock-probe.js';
import { agentPairProgress, type Progress } from './progress.js';
import { createRemoteUpdateControl } from './remote-update.js';
import { registerRuntimeOwner } from './runtime-owner.js';

const BACKEND = 'deepseek-harness';
/** `project` is the folder for chats started on the phone; the pairing always covers the whole computer. */
interface Config { device: true; displayName?: string; project: string; home?: string; token: string; command: string; port: number; host: string; relay?: DshRelayConfig }

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name); if (i < 0) return undefined;
  const value = args[i + 1]; if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`); return value;
}
/** The harness home dsh itself uses; an explicit `DSH_HOME` wins, as it does for dsh. */
export function dshHome(saved?: string): string {
  const value = saved ?? process.env.DSH_HOME;
  return value && isAbsolute(value) ? value : join(homedir(), '.dsh');
}

export async function handleDshCommand(args: string[]): Promise<void> {
  const progress = agentPairProgress(args, BACKEND, 'DeepSeek Harness');
  try { await runDshCommand(args, progress); }
  catch (error) { progress.fail(); await reportStartupFailure(BACKEND, args, error); throw error; }
  finally { progress.stop(); }
}

async function runDshCommand(args: string[], progress: Progress): Promise<void> {
  const command = args[0] ?? 'pair';
  if (await handleAgentDiagnostics(BACKEND, args)) return;
  if (!['pair', 'run', 'doctor', 'status', 'start', 'restart', 'stop', 'logs', 'reset'].includes(command)) throw new Error('Use deepseek-harness pair, run, start, restart, stop, status, doctor, logs or reset');
  if (flag(args, '--project')) throw new Error('DeepSeek Harness pairs the whole computer; choose a folder when starting a chat on the phone.');
  const environment = args.includes('--preview') ? 'preview' : 'production';
  const configPath = resolve(flag(args, '--config') ?? join(homedir(), '.clawket', BACKEND, 'device', environment, 'runtime.json'));
  const directory = dirname(configPath);
  if (command === 'stop' || command === 'reset') forgetAutostart(BACKEND, configPath);
  if (args.includes('--supervised')) restoreSearchPath(BACKEND, configPath);
  if (!existsSync(configPath) && ['start', 'restart', 'stop', 'reset', 'run'].includes(command)) {
    if (command === 'stop' || command === 'reset') {
      const message = 'DeepSeek Harness has no saved pairing at this scope.';
      console.log(args.includes('--json') ? JSON.stringify({ ok: true, message, configPath }) : message); return;
    }
    throw new Error('Pair this connection first, or select its original --config.');
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const save = (value: Config) => { writeFileSync(configPath + '.pending', JSON.stringify(value, null, 2), { mode: 0o600 }); renameSync(configPath + '.pending', configPath); };
  let config: Config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {
    device: true, project: deviceChatsRoot(configPath), command: flag(args, '--dsh-command') ?? DSH_AUTOMATIC_COMMAND,
    token: randomBytes(32).toString('hex'), port: Number(flag(args, '--port') ?? (environment === 'preview' ? 17884 : 17883)), host: '127.0.0.1',
  };
  if (config.relay) config.relay = migrateOfficialRelayConfig(config.relay, BACKEND);
  if (command === 'pair' && flag(args, '--port')) config.port = Number(flag(args, '--port'));
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error('Invalid DeepSeek Harness Bridge port');
  const sessionsDirectory = join(directory, 'sessions');
  if (['pair', 'stop', 'restart', 'reset', 'start'].includes(command)) {
    let health: object | undefined;
    const explicitStop = ['stop', 'restart', 'reset'].includes(command);
    let stoppedOwned = false;
    if (explicitStop) {
      try { await dshControl(config, 'bridge.stop'); stoppedOwned = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw error; }
    } else {
      try { health = await dshControl(config); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw error; }
    }
    if (command === 'pair' && health) {
      // Refreshing pairing never waits for tasks (owner decision 2026-10-06): only this Bridge's own replies stop.
      progress.update('Stopping the previous DeepSeek Harness bridge…');
      await dshControl(config, 'bridge.stop'); stoppedOwned = true;
    }
    if (!health && !stoppedOwned && ['pair', 'start', 'restart'].includes(command) && ownerLockBlocksStart(join(sessionsDirectory, 'owner.lock'))) {
      throw new Error('The saved DeepSeek Harness bridge is locked without verified health. Inspect logs before starting another runtime.');
    }
    if (stoppedOwned) {
      const deadline = Date.now() + 15_000;
      while (existsSync(join(sessionsDirectory, 'owner.lock'))) { if (Date.now() > deadline) throw new Error('DeepSeek Harness bridge is still stopping; retry after it exits.'); await new Promise(r => setTimeout(r, 100)); }
    }
    if (command === 'reset') {
      if (existsSync(join(sessionsDirectory, 'owner.lock'))) throw new Error('Stop the DeepSeek Harness bridge before resetting pairing');
      if (existsSync(configPath)) unlinkSync(configPath);
      console.log(args.includes('--json') ? JSON.stringify({ ok: true, backend: BACKEND, configPath, historyRetained: true }) : 'DeepSeek Harness pairing cleared. Conversations on this computer are untouched.');
      return;
    }
    if (command === 'stop') { console.log(stoppedOwned ? 'DeepSeek Harness bridge stopped.' : 'DeepSeek Harness bridge is offline.'); return; }
    if (command === 'start' && health) { console.log('DeepSeek Harness bridge is already running.'); return; }
    if (command === 'start' || command === 'restart') { await startDshBackground(['run', '--config', configPath], join(directory, `${BACKEND}.log`)); return; }
  }
  progress.update('Starting DeepSeek Harness…');
  if (command === 'pair' && !args.includes('--foreground')) {
    await startDshBackground([...args, '--config', configPath], join(directory, `${BACKEND}.log`), progress); return;
  }
  const show = (text: string) => { if (process.send) process.send({ type: `${BACKEND}.display`, text }); else { progress.succeed(); console.log(text); } };
  const installed = await inspectDshInstallation(config.command);
  mkdirSync(config.project, { recursive: true, mode: 0o700 });
  const service = new DshService({ bridgeVersion: readCliVersion(), remoteUpdate: createRemoteUpdateControl(),
    linkUpgrade: linkControl('deepseek-harness', () => config, args.includes('--preview')), home: dshHome(config.home), directory: sessionsDirectory,
    executable: installed.executable, helperNode: installed.helperNode, defaultProject: config.project });
  let server: DshServer | undefined, relay: DshRelay | undefined;
  let releaseOwner: (() => Promise<void>) | undefined;
  try {
    await service.health();
    let qrPayload: string | undefined, invited: Awaited<ReturnType<typeof inviteAgent>> = null;
    if (command === 'pair') {
      const displayName = typeof config.displayName === 'string' && config.displayName.trim() || defaultDeviceConnectionName('DeepSeek Harness');
      config.displayName = displayName;
      if (args.includes('local') || args.includes('--local')) {
        config.host = flag(args, '--host') ?? '0.0.0.0'; config.relay = undefined;
        const address = flag(args, '--address') ?? Object.values(networkInterfaces()).flat().find(a => a?.family === 'IPv4' && !a.internal)?.address;
        if (!address) throw new Error('No LAN address found. Supply --address reachable-from-phone');
        qrPayload = JSON.stringify({ version: 1, backendKind: BACKEND, mode: 'local', url: `ws://${address}:${config.port}/v1/${BACKEND}/ws`, token: config.token, displayName });
      } else {
        progress.update('Requesting a pairing code for DeepSeek Harness…');
        const registryUrl = canonicalizeOfficialRelayUrl(flag(args, '--registry') ?? officialRelayEndpoints(BACKEND, environment).registryUrl, BACKEND);
        const url = new URL(registryUrl);
        if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('DeepSeek Harness Registry requires HTTPS');
        const registered = await registerAgent({ name: 'DeepSeek Harness', registryUrl, previous: config.relay, displayName });
        qrPayload = JSON.stringify({ v: 2, k: 'cp', b: BACKEND, s: registryUrl, g: registered.gatewayId, a: registered.accessCode, n: displayName });
        config.host = '127.0.0.1'; config.relay = { registryUrl, relayUrl: registered.relayUrl, gatewayId: registered.gatewayId, relaySecret: registered.relaySecret };
        try {
          invited = await inviteAgent('DeepSeek Harness', registryUrl, registered, qrPayload);
          if (invited) config.relay.invitation = invited.invitation;
        } catch { console.error('Code invitation unavailable; scan the QR code instead.'); }
      }
      save(config);
    } else if (!existsSync(configPath)) throw new Error('Pair this DeepSeek Harness connection first');
    server = new DshServer(service, config.token, message => console.error(`[${Date.now()}] ${message}`)); await server.start(config.port, config.host);
    if (config.relay) {
      progress.update('Connecting to Clawket Relay…');
      relay = new DshRelay(service, config.relay, invitation => { config.relay!.invitation = invitation; save(config); }, message => console.error(`[${Date.now()}] ${message}`));
      relay.start();
      // The service starts saved Agents at boot, often before the network; the relay keeps trying by itself.
      if (!args.includes('--supervised')) await relay.waitUntilReady();
    }
    releaseOwner = await registerRuntimeOwner({ backend: BACKEND, configPath, prepare: () => service.prepareForUpdate(), stop: () => service.emit('shutdown') });
    if (process.send) rememberAutostart(BACKEND, configPath);
    const running = process.send ? `DeepSeek Harness · ${installed.source === 'desktop' ? 'desktop app' : 'CLI'} ${installed.version} is running in the background. Use clawket deepseek-harness status / stop.`
      : 'DeepSeek Harness is running. Keep this terminal open. Ctrl+C stops it.';
    if (qrPayload) {
      const output = flag(args, '--qr-file'); if (output) await QRCode.toFile(resolve(output), qrPayload);
      const pairing = { name: 'DeepSeek Harness', code: invited?.code, link: invited?.link, expiresAt: invited?.invitation.expiresAt };
      show(forChat(args) ? chatPairingText(pairing, args) : pairingText({ ...pairing, qr: await QRCode.toString(qrPayload, { type: 'terminal', small: true }),
        qrImagePath: output && resolve(output), notes: [running] }));
    } else show(running);
    await new Promise<void>(done => { const stop = () => { process.off('SIGINT', stop); process.off('SIGTERM', stop); service.off('shutdown', stop); done(); }; process.once('SIGINT', stop); process.once('SIGTERM', stop); service.once('shutdown', stop); process.send?.({ type: `${BACKEND}.ready` }); });
  } finally { await releaseOwner?.(); relay?.stop(); if (server) await server.stop(); else await service.stop(); }
}
