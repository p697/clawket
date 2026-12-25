// An engine as a process of its own, which the test steers by messages.
import { startEngine } from '../src/start';
import { fake } from './serve';

interface Wish {
  home: string;
  version: string;
  by?: 'service' | 'desktop' | 'terminal';
  after?: string;
  turns?: number;
}
export type Said = { t: 'none' | 'ended' } | { t: 'owner'; nonce: string } | { t: 'silent' | 'failed'; message: string };

const say = (said: Said) => process.send?.(said);
const { by = 'terminal', turns = 0, ...wish } = JSON.parse(process.argv[2]!) as Wish;

async function main() {
  const played = Object.assign(fake(), { turns });
  process.on('message', (message: { turns?: number; stop?: true; block?: number }) => {
    if (message.turns !== undefined) played.turns = message.turns;
    if (message.stop) void engine?.stop();
    if (message.block) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, message.block);
  });
  const engine = await startEngine({ ...wish, by, serve: played.serve });
  if (!engine) {
    say({ t: 'none' });
    process.exit(0);
  }
  say({ t: 'owner', nonce: engine.info.nonce });
  await engine.ended;
  say({ t: 'ended' });
  // The message leaves before the process does.
  setTimeout(() => process.exit(0), 50);
}
main().catch((error: Error) => {
  say({ t: error.name === 'SilentEngine' ? 'silent' : 'failed', message: String(error.stack) });
  setTimeout(() => process.exit(1), 50);
});
