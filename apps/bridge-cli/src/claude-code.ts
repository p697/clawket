import { linkControl } from './engine-control.js';
import { canonicalizeOfficialRelayUrl, migrateOfficialRelayConfig, officialRelayEndpoints, sameRelayRegistry } from '@clawket/bridge-core';
import { ownerLockBlocksStart } from './owner-lock-probe.js';
import { deviceChatsRoot } from './device-chats.js';
import { registerRuntimeOwner } from './runtime-owner.js';
import { createRemoteUpdateControl } from './remote-update.js';
import { readCliVersion } from './metadata.js';
import { handleAgentDiagnostics } from './operations.js';
import { claudeControl, startClaudeBackground } from './claude-code-lifecycle.js';
import { agentPairProgress, type Progress } from './progress.js';
import { defaultDeviceConnectionName } from './device-connection-name.js';
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, unlinkSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { buildPairingSessionDraft, securePairingCodeKeyHex } from '@clawket/bridge-core';
import { ClaudeService, ClaudeServer, ClaudeRelay, inspectClaudeInstallation, type ClaudeRelayConfig } from '@clawket/bridge-runtime';
import QRCode from 'qrcode';
import { reportStartupFailure } from './agent-startup.js';
import { ensureClaudeSignedIn } from './claude-code-sign-in.js';

interface Config { device?: boolean; displayName?: string; project: string; token: string; command: string; port: number; host: string; relay?: ClaudeRelayConfig }
function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name); if (i < 0) return undefined;
  const value = args[i + 1]; if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`); return value;
}
async function post<T>(url: string, body: object): Promise<T> {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000), redirect: 'error' });
  if (!response.ok) throw new Error(`Claude Registry returned HTTP ${response.status}`);
  return response.json() as Promise<T>;
}
export async function handleClaudeCommand(args: string[]): Promise<void> {
  const progress = agentPairProgress(args, 'claude-code', 'Claude Code');
  try { await runClaudeCommand(args, progress); }
  catch (error) { progress.fail(); await reportStartupFailure('claude-code', args, error); throw error; }
  finally { progress.stop(); }
}

async function runClaudeCommand(args: string[], progress: Progress): Promise<void> {
  const command = args[0] ?? 'pair';
  if (await handleAgentDiagnostics('claude-code', args)) return;
  if (!['pair', 'run', 'doctor', 'status', 'start', 'restart', 'stop', 'logs', 'reset'].includes(command)) throw new Error('Use claude-code pair, run, start, restart, stop, status, doctor, logs or reset');
  if (args.includes('--device') && flag(args, '--project')) throw new Error('Choose --device or --project, not both');
  const device = args.includes('--device') || (!flag(args, '--project') && !flag(args, '--config'));
  const deviceRoot = deviceChatsRoot(resolve(flag(args, '--config') ?? join(homedir(), '.clawket', 'claude-code', 'device', args.includes('--preview') ? 'preview' : 'production', 'runtime.json')));
  if (device) mkdirSync(deviceRoot, { recursive: true, mode: 0o700 });
  const requestedProject = resolve(flag(args, '--project') ?? (device ? deviceRoot : process.cwd()));
  const project = flag(args, '--config') && !existsSync(requestedProject) ? requestedProject : realpathSync(requestedProject);
  const projectId = createHash('sha256').update(project).digest('hex').slice(0, 16);
  const configPath = resolve(flag(args, '--config') ?? join(homedir(), '.clawket', 'claude-code', device ? 'device' : projectId, args.includes('--preview') ? 'preview' : 'production', 'runtime.json'));
  const directory = dirname(configPath);
  if (!existsSync(configPath) && ['start', 'restart', 'stop', 'reset', 'run'].includes(command)) {
    if (command === 'stop' || command === 'reset') {
      const message = 'Claude Code has no saved pairing at this scope.';
      console.log(args.includes('--json') ? JSON.stringify({ ok: true, message, configPath }) : message); return;
    }
    throw new Error('Pair this connection first, or select its original --config / --project.');
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const save = (value: Config) => { writeFileSync(configPath + '.pending', JSON.stringify(value, null, 2), { mode: 0o600 }); renameSync(configPath + '.pending', configPath); };
  const configExists = existsSync(configPath);
  let config: Config = configExists ? JSON.parse(readFileSync(configPath, 'utf8')) : { device, project, command: flag(args, '--claude-command') ?? 'claude', token: randomBytes(32).toString('hex'), port: Number(flag(args, '--port') ?? (18000 + (parseInt(projectId.slice(0, 4), 16) % 10000) * 2 + (args.includes('--preview') ? 1 : 0))), host: '127.0.0.1' };
  if (existsSync(configPath) && ((args.includes('--device') && config.device !== true) || (flag(args, '--project') && config.device === true))) throw new Error('This pairing has a different scope. Choose a separate config for the new scope.');
  if (config.relay) config.relay = migrateOfficialRelayConfig(config.relay, 'claude-code');
  const label = config.device ? 'Computer' : basename(config.project);
  if (command === 'pair' && flag(args, '--port')) config.port = Number(flag(args, '--port'));
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error('Invalid Claude Bridge port');
  if (['pair', 'stop', 'restart', 'reset', 'start'].includes(command)) {
    let health: { model: string; modelReady: boolean } | undefined;
    const explicitStop = ['stop', 'restart', 'reset'].includes(command);
    let stoppedOwned = false;
    if (explicitStop) {
      try { await claudeControl(config, 'bridge.stop'); stoppedOwned = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw error; }
    } else {
      try { health = await claudeControl(config); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw error; }
    }
    if (command === 'pair' && health) {
      // Refreshing pairing never waits for tasks (owner decision 2026-10-06): restarting this Bridge interrupts only
      // its own replies; Claude Code conversations running in the app or a terminal are separate processes.
      progress.update('Stopping the previous Claude Code bridge…');
      await claudeControl(config, 'bridge.stop'); stoppedOwned = true;
    }
    if (!health && !stoppedOwned && ['pair', 'start', 'restart'].includes(command) && ownerLockBlocksStart(join(directory, 'sessions', 'owner.lock'))) {
      throw new Error('The saved Claude Code owner is locked without verified health. Inspect logs before starting another runtime.');
    }
    if (stoppedOwned) {
      const deadline = Date.now() + 10000;
      while (existsSync(join(directory, 'sessions', 'owner.lock'))) { if (Date.now() > deadline) throw new Error('Claude Code is still stopping; retry after it exits.'); await new Promise(r => setTimeout(r, 100)); }
    }
    if (command === 'reset') { if (existsSync(join(directory, 'sessions', 'owner.lock'))) throw new Error('Stop the Claude owner before resetting pairing'); if (existsSync(configPath)) unlinkSync(configPath); console.log(args.includes('--json') ? JSON.stringify({ ok: true, backend: 'claude-code', configPath, historyRetained: true }) : 'Claude pairing cleared. Session history retained.'); return; }
    if (command === 'stop') { console.log(stoppedOwned ? 'Claude Bridge stopped.' : 'Claude Bridge is offline.'); return; }
    if (command === 'start' && health) { console.log('Claude Bridge is already running.'); return; }
    if (command === 'start' || command === 'restart') { if (!existsSync(configPath)) throw new Error('Pair this Claude connection first'); await startClaudeBackground(['run', '--config', configPath], join(directory, 'claude-code.log')); return; }
  }
  // The detached child (--foreground over IPC) has no terminal; its launcher already checked sign-in.
  if (command === 'pair' && !(process.send && args.includes('--foreground'))) {
    await ensureClaudeSignedIn(config.command, { progress, interactive: !!process.stdin.isTTY && !!process.stdout.isTTY && !args.includes('--json') });
  }
  progress.update('Starting Claude Code…');
  if (command === 'pair' && !args.includes('--foreground')) {
    // The child receives --config before it exists; preserve the parent's explicit scope.
    await startClaudeBackground([...args, ...(config.device && !args.includes('--device') ? ['--device'] : []), '--config', configPath], join(directory, 'claude-code.log'), progress); return;
  }
  const show = (text: string) => { if (process.send) process.send({ type: 'claude-code.display', text }); else { progress.succeed(); console.log(text); } };
  const installed = await inspectClaudeInstallation(config.command, {}, readCliVersion());
  const service = new ClaudeService({ bridgeVersion: readCliVersion(), remoteUpdate: createRemoteUpdateControl(),
    linkUpgrade: linkControl('claude-code', () => config, args.includes('--preview')), project: config.project, directory: join(directory, 'sessions'), executable: installed.executable, device: config.device });
  let server: ClaudeServer | undefined, relay: ClaudeRelay | undefined;
  let releaseOwner: (() => Promise<void>) | undefined;
  try {
    await service.health();
    let qrPayload: string | undefined, code: string | undefined;
    if (command === 'pair') {
      const displayName = typeof config.displayName === 'string' && config.displayName.trim() || defaultDeviceConnectionName('Claude Code');
      config.displayName = displayName;
      if (args.includes('local') || args.includes('--local')) {
        config.host = flag(args, '--host') ?? '0.0.0.0'; config.relay = undefined;
        const address = flag(args, '--address') ?? Object.values(networkInterfaces()).flat().find(a => a?.family === 'IPv4' && !a.internal)?.address;
        if (!address) throw new Error('No LAN address found. Supply --address reachable-from-phone');
        qrPayload = JSON.stringify({ version: 1, backendKind: 'claude-code', mode: 'local', url: `ws://${address}:${config.port}/v1/claude-code/ws`, token: config.token, displayName });
      } else {
        progress.update('Requesting a pairing code for Claude Code…');
        const registryUrl = canonicalizeOfficialRelayUrl(flag(args, '--registry') ?? (args.includes('--preview') ? officialRelayEndpoints('claude-code', 'preview').registryUrl : officialRelayEndpoints('claude-code', 'production').registryUrl), 'claude-code');
        const url = new URL(registryUrl);
        if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Claude Registry requires HTTPS');
        const previous = config.relay;
        const previousRegistry = previous?.registryUrl ?? (() => { try { return JSON.parse(previous?.invitation?.qrPayload ?? '{}').s; } catch { return undefined; } })();
        const registered = previous && sameRelayRegistry(previousRegistry, registryUrl)
          ? { ...previous, ...await post<{ accessCode: string }>(registryUrl.replace(/\/$/, '') + '/v1/pair/access-code', { gatewayId: previous.gatewayId, relaySecret: previous.relaySecret, displayName }) }
          : await post<{ gatewayId: string; relaySecret: string; relayUrl: string; accessCode: string }>(registryUrl.replace(/\/$/, '') + '/v1/pair/register', { displayName });
        if (!registered.gatewayId || !registered.relaySecret || !registered.relayUrl || !registered.accessCode) throw new Error('Invalid Claude registration');
        qrPayload = JSON.stringify({ v: 2, k: 'cp', b: 'claude-code', s: registryUrl, g: registered.gatewayId, a: registered.accessCode, n: displayName });
        const draft = buildPairingSessionDraft({ ...registered, qrPayload });
        config.host = '127.0.0.1'; config.relay = { registryUrl, relayUrl: registered.relayUrl, gatewayId: registered.gatewayId, relaySecret: registered.relaySecret };
        try {
          const invitation = await post<{ sessionId: string; expiresAt: string; capabilities?: string[] }>(registryUrl.replace(/\/$/, '') + '/v1/pair/session', draft.request);
          if (invitation.capabilities?.includes('pairing.secure-short-code.v2') && /^ps_[a-f0-9]{64}$/.test(invitation.sessionId) && Number.isFinite(Date.parse(invitation.expiresAt))) {
            config.relay.invitation = { ...invitation, codeKeyHex: securePairingCodeKeyHex(draft.shortPairingCode), qrPayload, attempts: 0 }; code = draft.shortPairingCode;
          }
        } catch { console.error('Code invitation unavailable; scan the QR code instead.'); }
      }
      save(config);
    } else if (!existsSync(configPath)) throw new Error('Pair this Claude connection first');
    server = new ClaudeServer(service, config.token, message => console.error(`[${Date.now()}] ${message}`)); await server.start(config.port, config.host);
    if (config.relay) {
      progress.update('Connecting to Clawket Relay…');
      relay = new ClaudeRelay(service, config.relay, invitation => { config.relay!.invitation = invitation; save(config); }, message => console.error(`[${Date.now()}] ${message}`));
      relay.start(); await relay.waitUntilReady();
    }
    releaseOwner = await registerRuntimeOwner({ backend: 'claude-code', configPath, prepare: () => service.prepareForUpdate(), stop: () => service.emit('shutdown') });
    if (code) show(`Pairing code: ${code}`);
    if (qrPayload) { show(await QRCode.toString(qrPayload, { type: 'terminal', small: true })); const output = flag(args, '--qr-file'); if (output) await QRCode.toFile(resolve(output), qrPayload); }
    show(process.send ? `Claude Code · ${label} is running in the background. ${config.device ? 'Choose a project when starting a chat on your phone.' : 'New chats use this project.'} Use clawket claude-code status / stop with the same pairing options.` : `Claude Code · ${label} is running. Keep this terminal open. Ctrl+C stops Clawket-owned Claude sessions.`);

    await new Promise<void>(done => { const stop = () => { process.off('SIGINT', stop); process.off('SIGTERM', stop); service.off('shutdown', stop); done(); }; process.once('SIGINT', stop); process.once('SIGTERM', stop); service.once('shutdown', stop); process.send?.({ type: 'claude-code.ready' }); });
  } finally { await releaseOwner?.(); relay?.stop(); if (server) await server.stop(); else await service.stop(); }
}
