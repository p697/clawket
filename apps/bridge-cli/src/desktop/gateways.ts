import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import nacl from 'tweetnacl';
import {
  buildHermesBridgeWsUrl, readOpenClawInfo, resolveGatewayAuth, resolveGatewayUrl, resolveHermesSourcePath,
} from '@clawket/bridge-runtime';
import { readLocalFile } from './invite.js';
import { DesktopError, type Endpoint } from './transport.js';

export function gatewayInstalled(backend: 'hermes' | 'openclaw'): boolean {
  if (backend === 'hermes') return existsSync(resolveHermesSourcePath())
    || existsSync(join(homedir(), '.clawket', 'hermes-bridge.json'));
  const info = readOpenClawInfo();
  return info.configFound || info.tokenConfigured || info.passwordConfigured;
}

export function gatewayEndpoint(backend: 'hermes' | 'openclaw', start: boolean): Endpoint {
  if (backend === 'hermes') {
    if (!existsSync(join(homedir(), '.clawket', 'hermes-bridge.json'))) throw new DesktopError('unsupported');
    const { port, token } = readLocalFile('hermes-bridge.json');
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !token) {
      throw new DesktopError('unverified');
    }
    return { url: buildHermesBridgeWsUrl('127.0.0.1', port, token), token };
  }
  const auth = resolveGatewayAuth();
  if ('error' in auth || !auth.label) throw new DesktopError('sign_in_required');
  const directory = join(homedir(), '.clawket', 'desktop');
  const file = join(directory, 'openclaw.seed');
  if (!existsSync(file)) {
    if (!start) throw new DesktopError('stopped');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 });
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size !== 32) throw new DesktopError('unverified');
  const pair = nacl.sign.keyPair.fromSeed(readFileSync(file));
  const id = createHash('sha256').update(pair.publicKey).digest('hex');
  const publicKey = Buffer.from(pair.publicKey).toString('base64url');
  const url = new URL(resolveGatewayUrl());
  if (url.hostname !== '127.0.0.1') throw new DesktopError('unsupported');
  return {
    url: url.href, token: '',
    challenge({ nonce, ts }) {
      if (typeof nonce !== 'string' || !nonce || !Number.isSafeInteger(ts)) throw new DesktopError('unverified');
      const client = process.platform === 'darwin'
        ? { id: 'openclaw-macos', mode: 'ui', platform: 'macos', deviceFamily: 'mac' }
        : { id: 'gateway-client', mode: 'ui', platform: process.platform, deviceFamily: 'desktop' };
      const scopes = ['operator.read', 'operator.write', 'operator.approvals'];
      const proof = ['v3', id, client.id, client.mode, 'operator', scopes.join(','), ts,
        auth.token ?? '', nonce, client.platform, client.deviceFamily].join('|');
      const signature = Buffer.from(nacl.sign.detached(Buffer.from(proof), pair.secretKey)).toString('base64url');
      return {
        minProtocol: 3, maxProtocol: 4, role: 'operator', scopes, caps: ['tool-events'], commands: [],
        client: { ...client, displayName: 'Clawket Desktop', version: '4.0' },
        device: { id, publicKey, signature, signedAt: ts, nonce },
        auth: auth.token ? { token: auth.token } : { password: auth.password },
      };
    },
  };
}
