import { fromBase64Url, toBase64Url, utf8 } from './text';

const ALGORITHMS = {
  ES256: { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' },
  RS256: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
} as const;

/** A signed token, or nothing when `pem` is no key of this kind. The platform's error would quote it. */
export async function signJwt(alg: keyof typeof ALGORITHMS, head: object, claims: object, pem: string): Promise<string | undefined> {
  const text = [{ alg, typ: 'JWT', ...head }, claims].map((part) => toBase64Url(utf8(JSON.stringify(part)))).join('.');
  const algorithm = ALGORITHMS[alg];
  const der = fromBase64Url(pem.replace(/-----[^-]+-----|\s/g, '').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, ''));
  if (!der?.length) return undefined;
  try {
    const key = await crypto.subtle.importKey('pkcs8', der, algorithm, false, ['sign']);
    return `${text}.${toBase64Url(new Uint8Array(await crypto.subtle.sign(algorithm, key, utf8(text))))}`;
  } catch {
    return undefined;
  }
}
