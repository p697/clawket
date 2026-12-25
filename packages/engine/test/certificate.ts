import { createSign, generateKeyPairSync, X509Certificate } from 'node:crypto';

const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const sequence = (...parts: Buffer[]) => der(0x30, ...parts);

/** One that signs itself, as a Gateway makes it. It is made anew each time, so no key lies in the repository. */
export function selfSigned(): { key: string; cert: string; fingerprint: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const signedWith = sequence(Buffer.from('06082a8648ce3d040302', 'hex'));
  const name = sequence(der(0x31, sequence(Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('gateway')))));
  const valid = sequence(...['200101000000Z', '490101000000Z'].map((at) => der(0x17, Buffer.from(at))));
  const body = sequence(der(0x02, Buffer.from([1])), signedWith, name, valid, name, publicKey.export({ type: 'spki', format: 'der' }));
  const signature = createSign('sha256').update(body).sign(privateKey);
  const { fingerprint256, raw } = new X509Certificate(sequence(body, signedWith, der(0x03, Buffer.from([0]), signature)));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${raw.toString('base64').replace(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`,
    fingerprint: fingerprint256.replace(/:/g, '').toLowerCase(),
  };
}
