import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Refused } from '@clawket/inbox';
import { KeyPair, fromBase64Url, toBase64Url } from '@clawket/link';
import { VersionedFile, readWhole, type Json, type Trouble } from './store/files';

const FILE = 'identity.json';

/** The keys of this computer. The first is what devices hold on to, the second what the relay knows it by. */
export interface Keys {
  self: KeyPair;
  /** The public half of the signing key names the room, so nobody else can take it. */
  room: string;
  /** Signed with the key of the room. */
  proof(text: string): { key: string; sig: string };
}

const roomOf = (pub: Uint8Array): string => toBase64Url(createHash('sha256').update(pub).digest().subarray(0, 16));

function readKeys({ link, sign: signing }: Json): Keys | undefined {
  try {
    const secret = fromBase64Url(String(link));
    const key = createPrivateKey({ key: Buffer.from(String(signing), 'base64url'), format: 'der', type: 'pkcs8' });
    if (!secret || key.asymmetricKeyType !== 'ed25519') return undefined;
    const pub = Buffer.from(createPublicKey(key).export({ format: 'jwk' }).x!, 'base64url');
    return {
      self: new KeyPair(secret),
      room: roomOf(pub),
      proof: (text) => ({ key: toBase64Url(pub), sig: sign(null, Buffer.from(text), key).toString('base64url') }),
    };
  } catch {
    return undefined;
  }
}

const freshKeys = (): Json => ({
  link: toBase64Url(KeyPair.create().secret()),
  sign: (generateKeyPairSync('ed25519').privateKey as KeyObject).export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
});

/**
 * `identity.json`. Every paired device trusts exactly this key, so losing it loses them all, and a computer that
 * quietly made another would look like a stranger to each. One is made only where there was none before.
 */
export class Identity {
  private readonly file: VersionedFile;
  private found: Keys | undefined;
  /** What is left of an identity that cannot be read any more. */
  private readonly lost: Trouble | undefined;

  /** `isKnown`: devices are paired with this computer, so it had an identity. */
  constructor(home: string, isKnown: boolean) {
    const path = join(home, FILE);
    this.file = new VersionedFile(path, { v: 1, min: 1 }, (data) => readKeys(data) !== undefined);
    this.found = this.file.data && readKeys(this.file.data);
    if (this.found) this.mend(path);
    // Damaged files were renamed at the start that found them. At every later one they would merely be missing.
    else if (this.file.troubles.length === 0) this.lost = remains(home, isKnown);
  }

  get troubles(): readonly Trouble[] {
    return this.lost ? [this.lost, ...this.file.troubles] : this.file.troubles;
  }

  /** There was one, and it cannot be read. Only the owner starts over, by resetting the engine. */
  get isLost(): boolean {
    return !this.found && this.troubles.some(({ what }) => what === 'broken');
  }

  /** Undefined: there is none yet, or it is lost. */
  get keys(): Keys | undefined {
    return this.found;
  }

  /** For what needs an identity. The first time it makes one, and it is on disk before anybody hears of it. */
  need(): Keys {
    if (this.found) return this.found;
    if (this.isLost) throw new Refused({ say: 'error.identityLost' });
    const data = freshKeys();
    try {
      this.file.write(data);
    } catch (error) {
      throw Object.assign(new Refused({ say: 'error.other' }), { cause: error });
    }
    return (this.found = readKeys(data)!);
  }

  end(): void {
    this.file.end();
  }

  /** The file is written once, so nothing else would ever make a damaged copy good again. */
  private mend(path: string): void {
    try {
      if (this.file.from === 'file' && readWhole(path) === readWhole(`${path}.bak`)) return;
    } catch {
      // There is no copy.
    }
    try {
      this.file.write(this.file.data!);
    } catch {
      // Reported in `troubles`, and one good file is enough for now.
    }
  }
}

function remains(home: string, isKnown: boolean): Trouble | undefined {
  const kept = readdirSync(home).filter((name) => name.startsWith(`${FILE}.`) && name.includes('.broken-')).sort().at(-1);
  return kept || isKnown ? { file: FILE, what: 'broken', ...(kept && { kept }) } : undefined;
}
