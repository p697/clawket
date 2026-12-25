import { KeyPair, toBase64Url } from '../src/dh';
import { sayHello } from '../src/hello';
import { Lines } from '../src/lines';
import { Stream } from '../src/stream';
import type { Message, Way } from '../src/wire';
import { ROOM, bytes } from './kit';
import { FakeDesk, turns } from './world';

export const computer = KeyPair.create();
export const setup = (options: Partial<ConstructorParameters<typeof Lines>[0]> = {}) => {
  const desk = new FakeDesk();
  return { desk, lines: new Lines({ self: computer, room: ROOM, desk, ...options }) };
};

/** A device that speaks frame by frame, so that a test can keep, repeat and mix them. */
export class Phone {
  readonly keys: KeyPair;
  readonly frames: Uint8Array[] = [];
  readonly said: string[] = [];
  readonly messages: Message[] = [];
  /** Data frames the device made, for repeating them. */
  readonly made: Uint8Array[] = [];
  stream!: Stream;
  readonly line;

  constructor(lines: Lines, { keys = KeyPair.create(), way = 'far' as Way } = {}) {
    this.keys = keys;
    this.line = lines.open({
      way,
      send: (frame) => void this.frames.push(new Uint8Array(frame)),
      waiting: () => 0,
      hint: (hint) => void this.said.push(hint.t),
      keep: () => void this.said.push('keep'),
      close: () => void this.said.push('close'),
    });
  }

  get key() { return toBase64Url(this.keys.pub); }
  get closed() { return this.said.includes('close'); }
  get names() { return this.messages.map(({ head }) => ('t' in head ? head.t : 'a' in head ? `${head.a} ${head.ok}` : head.c)); }

  hello = () => sayHello({ self: this.keys, computer: computer.pub, room: ROOM });

  /** Shakes hands. Nothing is sent on the new channel yet. */
  async shake(): Promise<this> {
    const hello = await this.hello();
    this.frames.length = 0;
    this.line.frame(hello.frame);
    await turns();
    const { tx, rx } = await hello.finish(this.frames.shift()!);
    this.stream = new Stream({
      side: 'device', tx, rx, onMessage: (message) => void this.messages.push(message), onEnd: (why) => void this.said.push(why),
      pipe: { send: (frame) => { this.made.push(frame); this.line.frame(frame); }, waiting: () => 0 },
    });
    return this;
  }

  say(t: string, fields: object = {}) { this.stream.send({ t }, bytes(JSON.stringify(fields))); }

  async read(): Promise<this> {
    await turns();
    for (const frame of this.frames.splice(0)) this.stream.take(frame);
    await turns();
    return this;
  }

  async open(place: object = {}): Promise<this> {
    await this.shake();
    this.say('open', { v: 1, caps: ['x'], app: '4', lang: 'zh-Hans', ...place });
    return this.read();
  }
}

export async function known(setting: ReturnType<typeof setup>, options: ConstructorParameters<typeof Phone>[1] = {}): Promise<Phone> {
  const phone = new Phone(setting.lines, options);
  setting.desk.devices.add(phone.key);
  return phone.open();
}
