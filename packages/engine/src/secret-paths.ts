import { posix, win32 } from 'node:path';

export interface Places {
  platform: NodeJS.Platform;
  /** The user's folder, under every name it has. */
  homes: readonly string[];
  /** The engine's own folder, under every name it has. */
  own: readonly string[];
}

/** Whatever starts with a dot is settings, a login or a history. The rest are keys and lists of passwords. */
const NAMES = new RegExp(
  '^(' + [
    '\\..+',
    'id_(rsa|dsa|ecdsa|ed25519).*',
    '.*\\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|keychain(-db)?|ovpn|mobileprovision|gpg|asc|ppk|tfvars|tfstate)',
    '(credentials?|secrets?|auth|oauth(_creds)?|tokens?|passwords?|service[-_]?account.*|openclaw|cookies|login data|local state|web data|logins|key[34]|wallet)(\\.(json|jsonl|ya?ml|toml|txt|ini|env|db|dat|sqlite3?|bak.*))?',
    'settings\\.local\\.json',
    '.*\\.env(\\..*)?',
  ].join('|') + ')$', 'i');
const FOLDERS = new Set([
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.git', '.password-store', '.clawket', '.mozilla', 'keychains', 'keyrings', 'cookies', 'credentials', 'secrets',
]);
/** Folders of the system that hold keys, or files that are none. */
const SYSTEM = {
  darwin: /^\/(private\/)?(etc|dev|\.vol|var\/(db|root))\//i,
  win32: /^[a-z]:\\(windows|programdata|system volume information)\\/i,
  linux: /^\/(etc|dev|proc|sys|run|boot|root|var\/lib)\//i,
};
/** Beside the hidden folders, this is where programs keep logins and browsers their profiles. */
const PRIVATE = {
  darwin: /^library\//i,
  win32: /^(appdata|application data|local settings)\//i,
  linux: /^snap\//i,
};
/** The few places in there where Agents put what they make. */
const OPEN = new RegExp(
  '^(' + [
    '\\.codex/(visualizations|generated_images|worktrees)',
    '\\.claude/(projects|plans|worktrees)',
    '\\.openclaw/(workspace[^/]*|media|canvas)',
    '\\.hermes/(workspace|media|images|cache)',
    'library/(application support/claude/side-session-notes|mobile documents|developer)',
    'appdata/local/temp',
  ].join('|') + ')/', 'i');
/** The words of other conversations. */
const TRANSCRIPT = /^\.claude\/projects\/.*\.jsonl$/i;

/**
 * Whether a file may hold a key, a password or a login. Such a file never leaves the computer, whoever asks and
 * whatever an Agent says of it. `path` is absolute and has no `..` in it. Asked for the path as it was named and
 * for the one it leads to. Capital letters never count, because on two of the three systems they do not.
 */
export function isSecret(path: string, { homes, own, platform }: Places): boolean {
  const { basename, relative, isAbsolute, sep } = platform === 'win32' ? win32 : posix;
  const system = platform === 'darwin' || platform === 'win32' ? platform : 'linux';
  // On a Mac the same folder has two names. On Windows a second colon names a hidden part of a file.
  const real = platform === 'darwin' ? path.replace(/^\/System\/Volumes\/Data(?=\/)/i, '') : path;
  if (platform === 'win32' && real.indexOf(':', 2) >= 0) return true;
  if (NAMES.test(basename(real)) || real.split(sep).some((folder) => FOLDERS.has(folder.toLowerCase()))) return true;
  const within = (folder: string): string | undefined => {
    const way = relative(folder.toLowerCase(), real.toLowerCase());
    return way === '..' || way.startsWith(`..${sep}`) || isAbsolute(way) ? undefined : way.split(sep).join('/');
  };
  if (own.some((folder) => within(folder) !== undefined)) return true;
  const ways = homes.map(within).filter((way) => way !== undefined);
  if (ways.length === 0) return SYSTEM[system].test(real);
  return ways.some((way) => TRANSCRIPT.test(way) || ((/^\.[^/]+\//.test(way) || PRIVATE[system].test(way)) && !OPEN.test(way)));
}
