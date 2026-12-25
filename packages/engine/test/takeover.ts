// Becomes the engine of a folder, leaves it again, and dies before the given change to the folder on the way.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { startEngine, type Opened } from '../src/start';
import { fake } from './serve';

const [home, count] = [process.argv[2]!, Number(process.argv[3])];

let changes = 0;
const dying = <Work extends (...args: never[]) => unknown>(work: Work): Work => ((...args: never[]) => {
  changes += 1;
  if (changes === count) process.kill(process.pid, 'SIGKILL');
  return work(...args);
}) as Work;
fs.linkSync = dying(fs.linkSync);
fs.renameSync = dying(fs.renameSync);
fs.rmSync = dying(fs.rmSync);
syncBuiltinESMExports();

async function main() {
  let opened: Opened | undefined;
  const engine = await startEngine({ home, by: 'terminal', version: '1.0.0', serve: (all) => {
    opened = all;
    return fake().serve(all);
  } });
  opened!.retire('1.0.1', 'idle');
  await engine!.ended;
  process.exit(0);
}
void main();
