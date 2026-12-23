import { generateKeyPair, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { createServer, request } from 'node:https';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';
import forge from 'node-forge';
import { Access, Denied, secret } from './access';
import { object, str } from './conversations';
import { configuredAgentName } from '../../mobile/src/services/agent-display-name';
import type { Agent, Workspace, History, Thread } from './model';
import { isSendRefusal } from '@clawket/agent-protocol';

type Params = Record<string, unknown>;
type Invitation = { ip: string; port: number; ca: string; proof: string };
const prefix = 'clawket-pair-v1.';
export function privateAddress(ip: string) {
  if (!isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return (
    ip === '127.0.0.1' ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}
export function interfaces() {
  return Object.values(networkInterfaces())
    .flatMap((n) => n || [])
    .filter((n) => !n.internal && privateAddress(n.address))
    .map((n) => n.address);
}

async function certificate(ip: string) {
  const pair = await promisify(generateKeyPair)('rsa', { modulusLength: 2048 });
  const key = pair.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(
    pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  );
  cert.serialNumber = '01' + randomBytes(15).toString('hex');
  cert.validity.notBefore = new Date(Date.now() - 300000);
  cert.validity.notAfter = new Date(Date.now() + 3600000);
  const name = [{ name: 'commonName', value: 'Clawket' }];
  cert.setSubject(name);
  cert.setIssuer(name);
  cert.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 7, ip }] }]);
  cert.sign(forge.pki.privateKeyFromPem(key), forge.md.sha256.create());
  return { key, cert: forge.pki.certificateToPem(cert) };
}

export function invitation(input: string): Invitation {
  if (!input.startsWith(prefix) || input.length > 4096) throw new Denied();
  const { ip, port, ca, proof } = JSON.parse(
    Buffer.from(input.slice(prefix.length), 'base64url').toString(),
  ) as Invitation;
  if (
    !privateAddress(ip) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !/^[\w-]{43}$/.test(proof)
  )
    throw new Denied();
  const cert = new X509Certificate(ca);
  if (!cert.checkIP(ip) || cert.subject !== 'CN=Clawket' || !cert.verify(cert.publicKey)) throw new Denied();
  return { ip, port, ca: cert.toString(), proof };
}

async function call(peer: Invitation, token: string, data: Params): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: peer.ip,
        port: peer.port,
        method: 'POST',
        path: '/conversation',
        agent: false,
        ca: peer.ca,
        minVersion: 'TLSv1.3',
        signal: AbortSignal.timeout(data.op === 'workspace' ? 9000 : 45000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      },
      async (res) => {
        try {
          const chunks: Buffer[] = [];
          let total = 0;
          for await (const chunk of res) {
            if ((total += chunk.length) > 12 * 1024 * 1024) throw Error();
            chunks.push(chunk);
          }
          if (res.statusCode === 401 || res.statusCode === 410) throw new Expired();
          if (res.statusCode === 403) throw new Denied();
          if (res.statusCode === 409 && data.op === 'send') {
            // A computer before this version answers without a body.
            const { error } = object(JSON.parse(Buffer.concat(chunks).toString() || '{}'));
            if (isSendRefusal(error)) throw Object.assign(Error(), { code: error });
          }
          if (res.statusCode !== 200) throw Error();
          resolve(JSON.parse(Buffer.concat(chunks).toString()));
        } catch (e) {
          reject(e);
        }
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(data));
  });
}

class Expired extends Error {}
const permitted = new Set(['history', 'workspace', 'send', 'queue', 'receipt', 'exit']);
export class Links {
  private served = new Map<string, () => void>();
  private peers = new Map<string, { addr: Invitation; token: string; agents: Agent[]; expires: number }>();
  constructor(
    private access: Access,
    private handle: (token: string, data: Params) => Promise<unknown>,
    private changed: () => void,
  ) {}

  async offer(ip: string, scope: string, write: boolean, additional: string[] = [], verify?: () => void) {
    if (!interfaces().includes(ip) || this.served.size >= 4) throw new Denied();
    const keys = await certificate(ip);
    verify?.();
    const proof = secret();
    let claimed = false;
    const g = this.access.request();
    this.access.allow(g.id, scope, write, Date.now(), additional);
    const expires = Date.now() + 90000;
    const server = createServer(
      { ...keys, minVersion: 'TLSv1.3', handshakeTimeout: 5000, headersTimeout: 8000, requestTimeout: 12000 },
      async (req, res) => {
        try {
          if (
            req.method !== 'POST' ||
            req.url !== '/conversation' ||
            req.headers['content-type'] !== 'application/json'
          )
            throw new Denied();
          const auth = req.headers.authorization;
          if (auth !== 'Bearer ' + (claimed ? g.token : proof)) throw new Denied();
          let size = 0;
          const chunks: Buffer[] = [];
          for await (const chunk of req) {
            if ((size += chunk.length) > 320000) throw new Denied();
            chunks.push(chunk);
          }
          const body = object(JSON.parse(Buffer.concat(chunks).toString()));
          const grant = this.access.get(g.token);
          let output;
          if (!claimed && auth === 'Bearer ' + proof && body.op === 'accept' && Date.now() < expires) {
            claimed = true;
            output = { token: g.token, expires: grant.expires };
            this.changed();
          } else {
            if (!claimed || auth !== 'Bearer ' + g.token || !permitted.has(str(body.op))) throw new Denied();
            output = await this.handle(g.token, body);
            if (body.op !== 'exit') this.access.get(g.token);
          }
          res
            .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
            .end(JSON.stringify(output));
        } catch (e) {
          let status = e instanceof Denied ? 403 : 409;
          try {
            this.access.get(g.token);
          } catch {
            status = 410;
          }
          // Only a send's fixed refusal code leaves this computer.
          const { code } = object(e);
          if (status === 409 && isSendRefusal(code))
            res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: code }));
          else res.writeHead(status).end();
        }
      },
    );
    server.maxConnections = 8;
    try {
      await new Promise<void>((ok, fail) => server.once('error', fail).listen(0, ip, ok));
      this.access.get(g.token);
      const addr = server.address();
      if (!addr || typeof addr === 'string' || this.served.size >= 4) throw Error();
      const timer = setInterval(() => {
        try {
          this.access.get(g.token);
          if (!claimed && Date.now() >= expires) throw Error();
        } catch {
          this.stop(g.id);
        }
      }, 1000);
      this.served.set(g.id, () => {
        clearInterval(timer);
        server.close();
        server.closeAllConnections();
      });
      this.changed();
      return {
        id: g.id,
        expires,
        invitation:
          prefix +
          Buffer.from(JSON.stringify({ ip, port: addr.port, ca: keys.cert, proof })).toString('base64url'),
      };
    } catch (e) {
      this.access.revoke(g.id);
      server.close();
      throw e;
    }
  }

  stop(id: string) {
    this.access.revoke(id);
    this.served.get(id)?.();
    this.served.delete(id);
    this.changed();
  }

  hosting(id: string) {
    return this.served.has(id);
  }
  async join(text: string) {
    if (this.peers.size >= 8) throw new Denied();
    const addr = invitation(text.trim());
    const result = object(await call(addr, addr.proof, { op: 'accept' }));
    const token = str(result.token),
      expires = Number(result.expires);
    if (!/^[\w-]{43}$/.test(token) || !Number.isFinite(expires)) throw new Denied();
    const id = 'peer-' + randomUUID();
    const agents = await this.read(addr, token, id).catch((error) => {
      void call(addr, token, { op: 'exit' }).catch(() => {});
      throw error;
    });
    const primary = agents.flatMap((a) => a.sessions).find((t) => t.selected);
    if (!primary || this.peers.size >= 8) {
      void call(addr, token, { op: 'exit' }).catch(() => {});
      throw new Denied();
    }
    this.peers.set(id, {
      addr,
      token,
      expires: Math.min(expires, Date.now() + 1800000),
      agents,
    });
    this.changed();
    return primary;
  }

  private async read(addr: Invitation, token: string, id: string) {
    const w = (await call(addr, token, { op: 'workspace' })) as Workspace;
    if (w.agents.length === 0) throw Error('offline');
    if (w.local || !Array.isArray(w.agents) || w.agents.length > 12) throw new Denied();
    let count = 0;
    const seen = new Set<string>();
    return w.agents.map((a, index): Agent => {
      if (
        !a ||
        !Array.isArray(a.sessions) ||
        !a.sessions.length ||
        (count += a.sessions.length) > 12 ||
        seen.has(a.id) ||
        !['codex', 'claude-code', 'deepseek-harness', 'openclaw', 'pi', 'hermes'].includes(a.backend)
      )
        throw new Denied();
      seen.add(a.id);
      const agentId = id + '-' + index;
      const keys = new Set<string>();
      const sessions = a.sessions.map((t): Thread => {
        if (keys.has(t.key)) throw new Denied();
        keys.add(t.key);
        if (
          !str(t.key) ||
          !str(a.id) ||
          !str(w.machine) ||
          typeof w.machine !== 'string' ||
          typeof t.title !== 'string' ||
          typeof t.preview !== 'string'
        )
          throw new Denied();
        return {
          id: agentId,
          selected: t.selected === true,
          key: t.key,
          title: t.title,
          openClawName: a.backend === 'openclaw' ? configuredAgentName({ name: str(t.openClawName) }) : undefined,
          preview: t.preview,
          updated: Number(t.updated) || 0,
          active: t.active === true,
          attention: t.attention === 'input' || t.attention === 'approval' ? t.attention : null,
          mode: w.write === true && (t.mode === 'send' || t.mode === 'queue') ? t.mode : 'watch',
          project: t.project && { id: str(t.project.id), name: str(t.project.name), available: false },
        };
      });
      return {
        id: agentId,
        remoteGroup: id,
        backend: a.backend,
        label: a.id,
        machine: w.machine,
        installed: true,
        connected: true,
        create: false,
        images: false,
        projects: [],
        sessions,
      };
    });
  }
  list() {
    return Array.from(this.peers.values()).flatMap((p) => p.agents);
  }
  private syncing = new Set<string>();
  private checked = new Map<string, number>();
  sync() {
    for (const [id, p] of this.peers) {
      if (Date.now() >= p.expires) {
        this.peers.delete(id);
        this.checked.delete(id);
        continue;
      }
      if (this.syncing.has(id) || Date.now() - (this.checked.get(id) || 0) < 6000) continue;
      this.syncing.add(id);
      this.checked.set(id, Date.now());
      void this.read(p.addr, p.token, id)
        .then((incoming) => {
          if (this.peers.get(id) !== p) return;
          // The source may reorder projects or temporarily lose an Agent.
          // Preserve local identities, and never silently add a new destination.
          const next = p.agents.map((old) => {
            const a = incoming.find((a) => a.label === old.label && a.backend === old.backend);
            if (!a) return { ...old, connected: false };
            if (
              a.machine !== old.machine ||
              a.sessions.some((t) => !old.sessions.some((s) => s.key === t.key))
            )
              throw new Expired();
            const sessions = old.sessions.map((t) => {
              const fresh = a.sessions.find((s) => s.key === t.key);
              return fresh ? { ...fresh, id: old.id } : { ...t, mode: 'watch' as const };
            });
            return { ...old, connected: true, sessions };
          });
          if (JSON.stringify(next) !== JSON.stringify(p.agents)) {
            p.agents = next;
            this.changed();
          }
        })
        .catch((e) => {
          if (this.peers.get(id) !== p) return;
          if (e instanceof Expired) {
            this.peers.delete(id);
            this.checked.delete(id);
            this.changed();
          } else if (p.agents.some((a) => a.connected)) {
            p.agents = p.agents.map((a) => ({ ...a, connected: false }));
            this.changed();
          }
        })
        .finally(() => this.syncing.delete(id));
    }
  }
  async route(id: string, params: Params) {
    const group = id.slice(0, id.lastIndexOf('-'));
    const p = this.peers.get(group);
    const agent = p?.agents.find((a) => a.id === id);
    if (!agent || !p || p.expires <= Date.now()) throw new Denied();
    if (params.op === 'disconnect') {
      this.peers.delete(group);
      this.checked.delete(group);
      this.changed();
      void call(p.addr, p.token, { op: 'exit' }).catch(() => {});
      return {};
    }
    const session = agent.sessions.find((t) => t.key === params.key);
    if (
      !agent.connected ||
      !session ||
      (params.op === 'send' && (session.mode !== 'send' || session.active)) ||
      (params.op === 'queue' && session.mode !== 'queue') ||
      !['history', 'send', 'queue', 'receipt'].includes(str(params.op))
    )
      throw new Denied();
    const output = await call(p.addr, p.token, { ...params, id: agent.label });
    if (this.peers.get(group) !== p || p.expires <= Date.now()) throw new Expired();
    if (params.op === 'history') {
      return projectHistory(output);
    }
    return output;
  }
  close() {
    for (const id of this.served.keys()) this.stop(id);
    this.peers.clear();
  }
}

export function projectHistory(output: unknown): History {
  const h = object(output);
  if (!Array.isArray(h.messages)) throw new Denied();
  const messages: History['messages'] = h.messages.map((raw) => {
    const m = object(raw);
    if (
      typeof m.text !== 'string' ||
      !str(m.id) ||
      !['user', 'assistant', 'tool', 'system'].includes(str(m.role))
    )
      throw new Denied();
    const tool = object(m.tool);
    const attachments = Array.isArray(m.attachments)
      ? m.attachments.map((value) => {
          const a = object(value);
          return {
            type: a.type === 'image' ? ('image' as const) : ('file' as const),
            name: str(a.name),
            content: str(a.content),
            mimeType: str(a.mimeType),
          };
        })
      : undefined;
    return {
      role: m.role as History['messages'][number]['role'],
      id: str(m.id),
      ...(m.role === 'system' &&
        (m.boundary === 'compaction' || m.boundary === 'reset') && { boundary: m.boundary }),
      ...(m.startsTurn === true && { startsTurn: true as const }),
      timestampMs: typeof m.timestampMs === 'number' ? m.timestampMs : undefined,
      text: m.text,
      idempotencyKey: str(m.idempotencyKey),
      attachments,
      tool:
        m.role === 'tool'
          ? {
              name: str(tool.name),
              callId: str(tool.callId) || undefined,
              summary: str(tool.summary),
              input: tool.input,
              output: tool.output,
              status:
                tool.status === 'success' || tool.status === 'error' || tool.status === 'running'
                  ? tool.status
                  : 'unknown',
            }
          : undefined,
    };
  });
  const run = object(h.run);
  return {
    messages,
    questions: [],
    approvals: [],
    partial: false,
    cursor: str(h.cursor) || undefined,
    transcript: str(h.transcript) || undefined,
    run: str(run.runId) ? { runId: str(run.runId), text: str(run.text), stoppable: false } : undefined,
  };
}
