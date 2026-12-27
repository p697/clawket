import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

export const address = 'clawket-app://ui/';
const MIME: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png' };
const ASSET = /^\/(?:index\.html|ui\.(?:js|css)|img\/[a-z0-9-]+\.png|lang\/[a-zA-Z0-9-]+\.js)$/;

/** A closed list of files in the installed page, plus media granted by the engine. No network fallback. */
export function scheme(root: string, policy: string, media: (request: Request) => Promise<Response>) {
  const refuse = () => new Response(null, { status: 404 });
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'GET' || !request.url.startsWith(address)) return refuse();
    const parsed = new URL(request.url);
    if (parsed.pathname === '/media') return media(request);
    const asset = parsed.pathname === '/' ? '/index.html' : parsed.pathname;
    if (!ASSET.test(asset) || !policy) return refuse();
    try {
      const data = await readFile(join(root, asset.slice(1)));
      return new Response(new Uint8Array(data), {
        headers: { 'content-type': MIME[extname(asset)], 'content-security-policy': policy, 'x-content-type-options': 'nosniff' },
      });
    } catch { return refuse(); }
  };
}
