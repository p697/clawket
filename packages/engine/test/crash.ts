// Sends some messages and dies at the given point: `write`, between writing a temporary file and renaming it,
// or `agent`, right after the Agent got a message. Every answer is written down when it leaves.
import fs, { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { Queue } from '../src/store/queue';
import { Receipts } from '../src/store/receipts';
import { KEY, agent, command, deliver, id } from './messages';

const [home, when, count] = [process.argv[2]!, process.argv[3]!, Number(process.argv[4])];
const die = () => process.kill(process.pid, 'SIGKILL');

let renames = 0;
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  renames += 1;
  if (when === 'write' && renames === count) die();
  rename(from, to);
};
syncBuiltinESMExports();

let taken = 0;
const { take } = agent(home);
const taking = (text: string) => take(text, () => {
  taken += 1;
  if (when === 'agent' && taken === count) die();
});
const answered = (text: string, to: string) => appendFileSync(join(home, 'answers.log'), `${text} ${to}\n`);

async function main() {
  const receipts = new Receipts(home);
  const queue = new Queue(home, receipts);
  for (const text of ['direct', 'queued one', 'queued two', 'queued three', 'create']) {
    answered(text, (await receipts.once(id(text), command(text, queue, taking))).to);
  }
  for (const text of ['queued one', 'queued two']) answered(text, await deliver(queue, text, taking));
  queue.unqueue(KEY, id('queued three').nonce);
  answered('queued three', 'back');
}
void main();
