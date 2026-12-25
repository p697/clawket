import { describe, expect, it } from 'vitest';
import { isSecret, type Places } from './secret-paths';

/** Written out by hand from section 17 of the contract, for each system in its own way of writing. */
interface Case {
  places: Places;
  /** Relative ones count from the user's folder. */
  secret: string[];
  open: string[];
}

const EVERYWHERE_SECRET = [
  'work/.env', 'work/.env.local', 'work/production.env', 'work/server.pem', 'work/id_ed25519', 'work/id_rsa.pub', 'work/push.p8', 'work/cert.p12',
  'work/tls.key', 'work/.npmrc', '.netrc', '.git-credentials', '.zsh_history', 'work/.git/config', 'work/credentials.json', 'work/secrets/db.txt', 'work/auth.json',
  '.ssh/config', '.gnupg/trustdb.gpg', '.aws/credentials', '.kube/config', '.docker/config.json', '.config/gh/hosts.yml',
  '.codex/auth.json', '.codex/config.toml', '.claude/.credentials.json', '.claude/settings.json', '.claude/projects/other/session.jsonl', '.gemini/oauth_creds.json',
  '.openclaw/openclaw.json', '.openclaw/credentials/oauth.json', '.openclaw/workspace/.env', '.hermes/auth.json', '.hermes/.env', '.pi/agent/auth.json', '.deepseek/config.toml',
  '.clawket/engine/owner.token', '.clawket/engine/thumbs/a.jpg', '.clawket',
];
const EVERYWHERE_OPEN = [
  'work/report.pdf', 'work/src/keys.ts', 'work/monkey.png', 'work/environment.md', 'work/src/oauth.ts', 'work/authors.md', 'Desktop/picture.png', 'work',
  '.codex/generated_images/one.png', '.codex/worktrees/a/app/README.md', '.claude/plans/plan.md', '.claude/projects/app/memory/note.md',
  '.openclaw/workspace/out.png', '.openclaw/workspace-second/out.png', '.openclaw/media/a.jpg', '.hermes/images/a.png',
];

const CASES: Record<'darwin' | 'linux' | 'win32', Case> = {
  darwin: {
    places: { platform: 'darwin', homes: ['/Users/me'], own: ['/Volumes/data/engine'] },
    secret: [
      'Library/Keychains/login.keychain-db', 'Library/Application Support/Google/Chrome/Default/History', 'Library/Cookies/Cookies.binarycookies', 'Library/Safari/History.db',
      'Library/Messages/chat.db', 'library/preferences/a.plist', '/System/Volumes/Data/Users/me/.ssh/config', '/Users/ME/.SSH/config', '/Users/me/Work/Server.PEM',
      '/etc/ssh/sshd_config', '/private/etc/passwd', '/private/var/db/a', '/.vol/16777220/2', '/dev/fd/3', '/Volumes/data/engine/devices.json', '/Volumes/DATA/Engine/uploads/a',
      '/Volumes/disk/app/.env',
    ],
    open: ['/private/var/folders/a/T/shot.png', '/tmp/a.png', '/Volumes/disk/app/out.png', 'Library/Developer/shot.png', 'Library/Mobile Documents/a.pdf', '/Volumes/data/engineering/a.md'],
  },
  linux: {
    places: { platform: 'linux', homes: ['/home/me'], own: ['/srv/engine'] },
    secret: [
      '.mozilla/firefox/a/key4.db', '.config/google-chrome/Default/History', '.config/chromium/Default/Web Data', '.local/share/keyrings/login.keyring', '.var/app/a/data',
      'snap/firefox/common/a', '/etc/shadow', '/proc/self/environ', '/sys/kernel/a', '/dev/sda', '/run/user/1000/a', '/root/a.txt', '/var/lib/a', '/srv/engine/devices.json',
      '/home/ME/.ssh/config', '/opt/app/.env',
    ],
    open: ['/tmp/shot.png', '/srv/app/out.png', '/opt/app/readme.md', '/srv/engine-room/a.md', '/home/other/shared.txt'],
  },
  win32: {
    places: { platform: 'win32', homes: ['C:\\Users\\Me'], own: ['D:\\engine'] },
    secret: [
      'AppData\\Roaming\\Microsoft\\Credentials\\A', 'AppData\\Roaming\\Microsoft\\Protect\\A', 'AppData\\Local\\Microsoft\\Vault\\A', 'AppData\\Local\\Google\\Chrome\\User Data\\Default\\History',
      'APPDATA\\Roaming\\Mozilla\\Firefox\\a', 'Local Settings\\a', 'C:\\Windows\\System32\\config\\SAM', 'c:\\programdata\\ssh\\ssh_host_rsa', 'D:\\Engine\\devices.json',
      'c:\\users\\me\\.ssh\\CONFIG', 'D:\\app\\.ENV', 'work\\report.pdf:hidden', 'work\\key.txt::$DATA',
    ],
    open: ['AppData\\Local\\Temp\\shot.png', 'D:\\app\\out.png', 'D:\\engineering\\a.md', 'C:\\Users\\Me\\Pictures\\a.png'],
  },
};

describe.each(Object.entries(CASES))('on %s', (_, { open, places, secret }) => {
  const isWindows = places.platform === 'win32';
  const full = (path: string): string => {
    if (/^(?:\/|[a-z]:)/i.test(path)) return path;
    return isWindows ? `${places.homes[0]}\\${path.replaceAll('/', '\\')}` : `${places.homes[0]}/${path}`;
  };

  it('keeps every key, login and profile here', () => {
    const paths = [...EVERYWHERE_SECRET, ...secret].map(full);
    expect(paths.filter((path) => !isSecret(path, places))).toEqual([]);
    console.log(`${places.platform}: ${paths.length} secret paths`);
  });

  it('gives what Agents make', () => {
    expect([...EVERYWHERE_OPEN, ...open].map(full).filter((path) => isSecret(path, places))).toEqual([]);
  });
});

it('knows a home folder that is a system folder elsewhere', () => {
  const places: Places = { platform: 'linux', homes: ['/root'], own: ['/root/.clawket/engine'] };
  expect(isSecret('/root/app/out.png', places)).toBe(false);
  expect(isSecret('/root/.ssh/config', places)).toBe(true);
});
