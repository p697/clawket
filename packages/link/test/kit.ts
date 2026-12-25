import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { KeyPair } from '../src/dh';
import type { LinkErrorCode } from '../src/errors';
import { answerHello, sayHello } from '../src/hello';
import { Stream, type Pipe } from '../src/stream';
import type { Message } from '../src/wire';

export const ROOM = 'AAECAwQFBgcICQoLDA0ODw';
export const hex = (text: string) => new Uint8Array(Buffer.from(text, 'hex'));
export const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
export const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
export const bytes = (value: string) => new TextEncoder().encode(value);
export const zeros = (size: number) => new Uint8Array(size);

/** Reads a vector file. A missing or empty one fails instead of passing on nothing. */
export function vectors<T>(name: string): T {
  const value = JSON.parse(readFileSync(fileURLToPath(new URL(`./vectors/${name}.json`, import.meta.url)), 'utf8')) as T;
  for (const list of Array.isArray(value) ? [value] : Object.values(value as object)) expect(list.length).toBeGreaterThan(0);
  return value;
}

/** The code an action fails with. Anything but a LinkError with a bare code as its text fails the test. */
export async function codeFrom(run: () => unknown): Promise<LinkErrorCode> {
  try {
    await run();
  } catch (error) {
    expect((error as Error).name).toBe('LinkError');
    const { code, message, cause } = error as Error & { code: LinkErrorCode };
    expect(message).toBe(code);
    expect(cause).toBeUndefined();
    return code;
  }
  throw new Error('it did not fail');
}

export async function shake(device = KeyPair.create(), computer = KeyPair.create()) {
  const hello = await sayHello({ self: device, computer: computer.pub, room: ROOM });
  const greeting = await answerHello(hello.frame, { self: computer, room: ROOM, caps: [] });
  return { hello, greeting, welcome: await hello.finish(greeting.frame) };
}

export class End {
  readonly frames: Uint8Array[] = [];
  readonly messages: Message[] = [];
  readonly ends: LinkErrorCode[] = [];
  /** What the socket says it still holds. */
  held = 0;
  readonly pipe: Pipe = { send: (frame) => void this.frames.push(frame), waiting: () => this.held };
  stream!: Stream;
}

/** Both ends of a finished handshake. Frames wait in `frames` until the test hands them over. */
export async function streams({ recognised = true, confirmed = true } = {}) {
  const { greeting, welcome } = await shake();
  const device = new End();
  const computer = new End();
  const open = (end: End, side: 'device' | 'computer', keys: Pick<typeof welcome, 'tx' | 'rx'>) => new Stream({
    side, pipe: end.pipe, tx: keys.tx, rx: keys.rx, onMessage: (message) => end.messages.push(message), onEnd: (why) => end.ends.push(why),
  });
  device.stream = open(device, 'device', welcome);
  computer.stream = open(computer, 'computer', greeting);
  if (confirmed) {
    device.stream.send({ t: 'open' });
    expect(computer.stream.confirm(device.frames.shift()!)).toBe('yes');
    if (recognised) computer.stream.recognise();
    await settle();
    expect(computer.messages.shift()?.head).toEqual({ t: 'open' });
  }
  return { device, computer, keys: { device: welcome, computer: greeting } };
}

/** Lets delivered messages reach their receiver. */
export const settle = async () => { for (let turn = 0; turn < 3; turn += 1) await new Promise((done) => setImmediate(done)); };

