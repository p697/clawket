import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { temporaryHome } from '../../test/home';
import { KEY, agent, command, deliver, id } from '../../test/messages';
import { buildScript, ended, start } from '../../test/script';
import { Queue } from './queue';
import { Receipts } from './receipts';

const MESSAGES = ['direct', 'queued one', 'queued two', 'queued three', 'create'];
const once = (list: string[], text: string) => list.filter((other) => other === text).length;

/** Every message is where its sender can find it, and none that arrived can go out again. */
function check(home: string) {
  const got = agent(home).got();
  const answers = existsSync(join(home, 'answers.log')) ? readFileSync(join(home, 'answers.log'), 'utf8').trim().split('\n') : [];
  const receipts = new Receipts(home);
  const queue = new Queue(home, receipts);
  for (const text of MESSAGES) {
    const states = queue.of(KEY).filter((entry) => entry.text === text).map(({ state }) => state);
    const unsure = queue.unsure(KEY).some((entry) => entry.text === text) || receipts.fate(id(text)).to === 'unsure';
    const arrived = once(got, text);
    expect(arrived, `${text} arrived`).toBeLessThanOrEqual(1);
    expect(states.length, `${text} is queued`).toBeLessThanOrEqual(1);
    if (arrived) expect(states, `${text} arrived and must not wait`).not.toContain('held');
    expect(states, `${text} goes out by itself`).not.toContain('waiting');
    // `closed`: the user took it back.
    const promised = answers.some((line) => line.startsWith(`${text} `)) && receipts.fate(id(text)).state !== 'closed';
    if (promised && !arrived) expect(states.length > 0 || unsure, `${text} was accepted and is lost`).toBe(true);
  }
  return { queue, receipts };
}

describe('messages when the engine is killed', () => {
  it('are neither lost nor doubled, at every write to the disk and after every call of the Agent', async () => {
    const script = await buildScript('crash', temporaryHome());
    const kills = { write: 0, agent: 0 };
    for (const when of ['write', 'agent'] as const) {
      for (let count = 1; ; count += 1) {
        const home = temporaryHome();
        const end = await ended(start(script, [home, when, String(count)]));
        const { queue, receipts } = check(home);
        const { got, take } = agent(home);
        // What the pages and the user do next: ask again under the same nonces, then release what is held.
        for (const text of MESSAGES) await receipts.once(id(text), command(text, queue, take)).catch(() => {});
        for (const { key, entry } of queue.open()) queue.settle(key, entry, 'unsure');
        for (const { nonce, text } of queue.of(KEY)) {
          queue.release(KEY, nonce);
          await deliver(queue, text, take);
        }
        for (const text of MESSAGES) {
          const to = receipts.fate(id(text));
          expect(once(got(), text), `${text} after a kill at ${when} ${count}`).toBeLessThanOrEqual(1);
          if (!once(got(), text)) expect(`${to.state} ${to.to}`, `${text} after a kill at ${when} ${count}`).toMatch(/unsure|closed/);
        }
        check(home);
        // The program came to its end before this point, so all of them have been tried.
        if (end === 0) break;
        kills[when] += 1;
      }
    }
    console.log(`Killed the engine before each of ${kills.write} writes and after each of ${kills.agent} messages`);
    expect(kills.write).toBeGreaterThan(30);
    expect(kills.agent).toBe(4);
  }, 120_000);
});
