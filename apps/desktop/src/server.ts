import { diagnostic } from './diagnostics';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Denied } from './access';
import type { Chat } from './chat';
import { names } from './model';
import { object, str } from './conversations';

const assets: Record<string, string> = {
  '/': 'text/html',
  '/ui.js': 'text/javascript',
  '/ui.css': 'text/css',
  '/last-train.jpg': 'image/jpeg',
  '/cat.svg': 'image/svg+xml',
};
for (const name of Object.keys(names)) assets['/' + name + '.png'] = 'image/png';
const issues = new Set([
  'history_changed',
  'archive_unavailable',
  'catalog_changed',
  'in_use',
  'approval_required',
  'sign_in_required',
  'project_required',
  'project_unavailable',
  'busy',
  'unavailable',
  'unverified',
  'timeout',
  'stopped',
  'unsupported',
  'pairing_unavailable',
  'update_required',
  'frame_too_large',
  'disconnected',
]);

export async function serve(chat: Chat, dir: string, port = 0, external?: string) {
  const remote = external && new URL(external);
  if (remote && (remote.protocol !== 'https:' || remote.origin !== external))
    throw Error('HTTPS origin required');
  let origin = '';
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    let action: unknown;
    const path = req.url || '';
    const local = 'http://' + req.headers.host === origin;
    const allowed = local ? origin : remote && req.headers.host === remote.host ? remote.origin : '';
    try {
      if (!allowed) throw new Denied();
      if (req.method === 'GET' && Object.hasOwn(assets, path)) {
        const data = await readFile(join(dir, path === '/' ? 'index.html' : path.slice(1)));
        res.writeHead(200, { 'Content-Type': assets[path] + '; charset=utf-8' }).end(data);
        return;
      }
      if (
        req.method !== 'POST' ||
        path !== '/api' ||
        req.headers.origin !== allowed ||
        req.headers['content-type'] !== 'application/json' ||
        req.headers['x-clawket'] !== '1'
      )
        throw new Denied();
      const token = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1] || '';
      if (token === chat.access.owner && !local) throw new Denied();
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 7200000) throw new Denied();
        chunks.push(chunk);
      }
      const body = object(JSON.parse(Buffer.concat(chunks).toString()));
      action = body.op;
      const data = await chat.handle(token, body, external || origin);
      if (token && token !== chat.access.owner && body.op !== 'exit') chat.access.get(token);
      if (action) diagnostic('accepted', action);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    } catch (error) {
      if (action) diagnostic('failed', action);
      const issue = str(object(error).code);
      let status = error instanceof Denied ? 403 : 409;
      const key = req.headers.authorization?.slice(7);
      if (key && key !== chat.access.owner) {
        try {
          chat.access.get(key);
        } catch {
          status = 401;
        }
      }
      res
        .writeHead(status, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: issues.has(issue) ? issue : 'unavailable' }));
    }
  });
  await new Promise<void>((resolve, reject) =>
    server.once('error', reject).listen(port, '127.0.0.1', resolve),
  );
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  origin = 'http://127.0.0.1:' + address.port;
  return {
    origin,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
