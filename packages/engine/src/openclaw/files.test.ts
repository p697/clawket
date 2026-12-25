import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { selfSigned } from '../../test/certificate';
import { KEY, No, startClaw, TOKEN } from '../../test/fake-gateway';
import { INBOUND } from './history';

const read = (data: Uint8Array | undefined): string => Buffer.from(data ?? []).toString();

describe('the files of a conversation', () => {
  it('that a person sent are read from the folder of the Gateway, and nothing else is', async () => {
    const { claw, folder, gateway } = await startClaw((fake) => {
      fake.write(KEY, 'user', 'Look', { __openclaw: { id: '1', media: [{ url: 'media://inbound/a1.png', contentType: 'image/png', fileName: 'roof.png', kind: 'image' }] } });
    });
    const inbound = join(folder, 'media', 'inbound');
    mkdirSync(inbound, { recursive: true });
    writeFileSync(join(inbound, 'a1.png'), 'a picture');
    writeFileSync(join(folder, 'media', 'private.txt'), 'private');
    symlinkSync(join(folder, 'media', 'private.txt'), join(inbound, 'link.txt'));
    const [message] = (await claw.page(KEY, {})).messages;
    const [attachment] = message!.attachments!;
    expect(attachment).toMatchObject({ artifactId: `${INBOUND}a1.png`, name: 'roof.png' });
    expect(read((await claw.file(KEY, attachment!.artifactId!))?.data)).toBe('a picture');
    for (const name of ['link.txt', '../private.txt', '..', '.', 'missing.png', 'a\0', '']) {
      expect(await claw.file(KEY, INBOUND + name), name).toBeUndefined();
    }
    expect(gateway.of('artifacts.download')).toEqual([]);
  });

  it('that the Agent made come from the Gateway, also by an address of its own', async () => {
    const seen: (string | undefined)[] = [];
    const server = createServer((request, response) => {
      seen.push(request.url, request.headers.authorization);
      response.end('a sound');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { claw, gateway } = await startClaw((fake) => {
        fake.on['artifacts.download'] = () => ({ artifact: { id: 'a', title: 'plan.txt', mimeType: 'text/plain' }, encoding: 'base64', data: 'QSBwbGFu' });
      });
      const file = await claw.file(KEY, 'a');
      expect([file?.name, file?.mime, read(file?.data)]).toEqual(['plan.txt', 'text/plain', 'A plan']);
      expect(gateway.of('artifacts.download')).toEqual([{ sessionKey: KEY, artifactId: 'a' }]);
      // An address elsewhere is never opened, and nothing is told there.
      gateway.on['artifacts.download'] = () => ({ artifact: { id: 'b' }, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/a.mp3` });
      await expect(claw.file(KEY, 'b')).rejects.toThrow();
      expect(seen).toEqual([]);
      gateway.on['artifacts.download'] = () => {
        throw new No('INVALID_REQUEST');
      };
      expect(await claw.file(KEY, 'c')).toBeUndefined();
      gateway.on['artifacts.download'] = () => ({ artifact: { id: 'd', sizeBytes: 90 * 1024 * 1024 }, url: '/a' });
      expect(await claw.file(KEY, 'd')).toBeUndefined();
      expect(JSON.stringify(seen)).not.toContain(TOKEN);
    } finally {
      server.close();
    }
  });

  it.each([['without TLS', undefined], ['with a certificate of its own', selfSigned()]])('come by an address of the Gateway %s, and only from that one', async (_, certificate) => {
    const seen: unknown[] = [];
    const url = '/api/artifacts/download/a?ticket=one';
    let known: { certificate?: string | null } = {};
    let address = () => ({ url: '', auth: {} });
    const { claw, gateway } = await startClaw((fake) => {
      if (certificate) fake.certificate = certificate;
      fake.on['artifacts.download'] = () => ({ artifact: { id: 'a', title: 'a.mp3', mimeType: 'audio/mpeg' }, url });
      fake.serve = (request, response) => {
        seen.push(request.url, request.headers.authorization);
        response.end('a sound');
      };
      address = () => fake.address;
    }, { gateway: () => ({ ...address(), ...known }) });
    const file = await claw.file(KEY, 'a');
    expect([file?.name, file?.mime, read(file?.data)]).toEqual(['a.mp3', 'audio/mpeg', 'a sound']);
    expect(seen).toEqual([url, undefined]);
    if (certificate) {
      for (const other of [selfSigned().fingerprint, null, undefined]) {
        known = { certificate: other };
        await expect(claw.file(KEY, 'a'), String(other)).rejects.toThrow();
      }
      expect(seen).toHaveLength(2);
      known = {};
    }
    gateway.serve = (_request, response) => void response.writeHead(302, { location: 'http://127.0.0.1:1/' }).end();
    expect(await claw.file(KEY, 'a')).toBeUndefined();
    gateway.serve = (_request, response) => {
      response.writeHead(200, { 'content-length': '10' }).write('half');
      setTimeout(() => response.destroy(), 20);
    };
    await expect(claw.file(KEY, 'a')).rejects.toThrow();
  });
});
