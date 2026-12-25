import { userInfo } from 'node:os';
import { join } from 'node:path';
import { system, windowsProgram, type System } from './system';

/** Where people install programs without telling the system. */
const USUAL = ['/opt/homebrew/bin', '/usr/local/bin'];
const USUAL_AT_HOME = ['.local/bin', '.npm-global/bin', '.volta/bin', '.bun/bin'];
/** Of the shell that was asked, not of the user. */
const OF_THE_SHELL = /^(?:PWD|OLDPWD|SHLVL|_|TERM)$/;

interface Asked {
  env: NodeJS.ProcessEnv;
  /** False when the shell was too slow, as right after a login, so that it is worth asking again. */
  answered: boolean;
  at: number;
}
const known = new WeakMap<System, Promise<Asked>>();
const AGAIN = 60_000;

/**
 * The environment for every program the engine starts for the user. A service and an app started from an icon
 * get only the bare one of the system, so the login shell is asked once what the user's terminal has: where
 * programs are, and where an Agent keeps its things. Kept in memory only, because it can hold keys.
 */
export async function userEnvironment(sys: System = system): Promise<NodeJS.ProcessEnv> {
  const last = known.get(sys);
  const asked = await last;
  if (asked && (asked.answered || Date.now() - asked.at < AGAIN)) return asked.env;
  // Somebody else may have asked again meanwhile.
  const next = known.get(sys) === last ? ask(sys) : known.get(sys)!;
  known.set(sys, next);
  return (await next).env;
}

async function ask(sys: System): Promise<Asked> {
  // The desktop app sets it to run the engine. Electron programs the engine starts would not open.
  const { ELECTRON_RUN_AS_NODE: _, ...own } = sys.env;
  if (sys.platform === 'win32') return { env: own, answered: true, at: 0 };
  const theirs = await askShell(sys, own);
  const paths = [theirs?.PATH, own.PATH].flatMap((path) => (path ?? '').split(':'));
  const all = [...paths, ...USUAL, ...USUAL_AT_HOME.map((folder) => join(sys.home, folder))];
  const PATH = [...new Set(all.filter((folder) => folder.startsWith('/')))].join(':');
  return { env: { ...theirs, ...own, PATH }, answered: theirs !== undefined, at: Date.now() };
}

/** The one time a shell is used. Marks around the answer keep out whatever its start files print. */
async function askShell(sys: System, own: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv | undefined> {
  const shell = [own.SHELL, shellOf(), sys.platform === 'darwin' ? '/bin/zsh' : '/bin/sh'].find((path) => path?.startsWith('/'))!;
  const said = await sys.run(shell, ['-ilc', String.raw`printf '<<<\0'; /usr/bin/env -0; printf '>>>'`], {
    timeout: 3000, env: { ...own, TERM: 'dumb' }, partial: true, apart: true,
  });
  const answer = /<<<\0([\s\S]*)>>>/.exec(said ?? '')?.[1];
  if (answer === undefined) return undefined;
  const pairs = answer.split('\0').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)] as const);
  return Object.fromEntries(pairs.filter(([name]) => name !== '' && !OF_THE_SHELL.test(name))) as NodeJS.ProcessEnv;
}

function shellOf(): string | undefined {
  try {
    return userInfo().shell ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The HTTP proxy for `host`, as `http://host:port`: the engine's own variable, then the usual ones, then the
 * setting of the system. Asked again for every connection, because it changes with the network.
 */
export async function proxyFor(host: string, sys: System = system): Promise<string | undefined> {
  const env = await userEnvironment(sys);
  if (env.CLAWKET_ENGINE_PROXY) return asProxy(env.CLAWKET_ENGINE_PROXY);
  // Often there is a SOCKS address beside the HTTP one. The engine speaks only HTTP to a proxy.
  const set = [env.HTTPS_PROXY, env.https_proxy, env.ALL_PROXY, env.all_proxy].map(asProxy).find(Boolean);
  if (set) return isExempt(host, (env.NO_PROXY ?? env.no_proxy ?? '').split(',')) ? undefined : set;
  const found = sys.platform === 'darwin' ? await macProxy(sys) : sys.platform === 'win32' ? await windowsProxy(sys) : undefined;
  return found && !isExempt(host, found.except) ? asProxy(found.proxy) : undefined;
}

interface Found {
  proxy: string;
  except: string[];
}

async function macProxy(sys: System): Promise<Found | undefined> {
  const said = (await sys.run('/usr/sbin/scutil', ['--proxy'])) ?? '';
  const value = (name: string) => new RegExp(`^\\s*${name} : (.+)$`, 'm').exec(said)?.[1]?.trim();
  if (value('HTTPSEnable') !== '1' || !value('HTTPSProxy')) return undefined;
  const list = /ExceptionsList : <array> \{([^}]*)\}/.exec(said)?.[1] ?? '';
  return { proxy: `${value('HTTPSProxy')}:${value('HTTPSPort') ?? 443}`, except: [...list.matchAll(/^\s*\d+ : (.+)$/gm)].map((line) => line[1]!.trim()) };
}

async function windowsProxy(sys: System): Promise<Found | undefined> {
  const key = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`;
  const said = (await sys.run(windowsProgram(sys, 'reg.exe'), ['query', key])) ?? '';
  const value = (name: string) => new RegExp(`^\\s*${name}\\s+REG_\\w+\\s+(.+)$`, 'm').exec(said)?.[1]?.trim();
  const server = value('ProxyServer');
  if (Number(value('ProxyEnable')) !== 1 || !server) return undefined;
  // Either one address for everything, or `http=a:1;https=b:2`.
  const proxy = server.includes('=') ? /(?:^|;)https=([^;]+)/i.exec(server)?.[1] : server;
  return proxy ? { proxy, except: (value('ProxyOverride') ?? '').split(';') } : undefined;
}

/** Only what an HTTP CONNECT can be sent to. */
function asProxy(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
    return url.protocol === 'http:' ? url.href.replace(/\/$/, '') : undefined;
  } catch {
    return undefined;
  }
}

/** `*`, a name, or a name with `*` or a leading dot, which also stands for everything below it. */
function isExempt(host: string, patterns: readonly string[]): boolean {
  return patterns.some((raw) => {
    const pattern = raw.trim().toLowerCase();
    if (pattern === '*') return true;
    const name = pattern.replace(/^\*?\./, '');
    return name !== '' && !name.includes('*') && (host.toLowerCase() === name || host.toLowerCase().endsWith(`.${name}`));
  });
}
