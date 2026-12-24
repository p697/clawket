import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dshSignIn } from './sign-in.js';

const KEY = 'refs:\n  DEEPSEEK_API_KEY: fake\n';
const ACCOUNT = 'records:\n  deepseek-account-platform/default:\n    kind: token\n    token: fake\n';
let root: string, home: string, launchDirectory: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dsh-sign-in-'));
  home = join(root, 'dsh'); launchDirectory = join(root, 'user');
  mkdirSync(home); mkdirSync(launchDirectory);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const signIn = (env: NodeJS.ProcessEnv = {}) => dshSignIn({ home, env, launchDirectory });
const credentials = (text: string) => writeFileSync(join(home, '.credentials.yaml'), text);

describe('dshSignIn', () => {
  it.each([
    ['nothing', '', { key: false, account: false }],
    ['a key', `version: 1\n${KEY}`, { key: true, account: false }],
    ['an account', `version: 1\n${ACCOUNT}`, { key: false, account: true }],
    ['both', `version: 1\n${KEY}${ACCOUNT}`, { key: true, account: true }],
    ['the unversioned layout', 'DEEPSEEK_API_KEY: fake\n', { key: true, account: false }],
    ['other providers only', 'version: 1\nrefs:\n  OTHER_KEY: fake\nrecords:\n  other/default:\n    kind: token\n', { key: false, account: false }],
    ['names in comments or values', 'version: 1\nrefs:\n  # DEEPSEEK_API_KEY: fake\n  OTHER: "deepseek-account-platform/default:"\n', { key: false, account: false }],
  ])('reads %s from the credentials file', (_label, text, expected) => {
    credentials(text);
    expect(signIn()).toEqual(expected);
  });

  it('has neither when no file exists', () => expect(signIn()).toEqual({ key: false, account: false }));

  it('assumes both when the credentials cannot be read or parsed, without repeating their text', () => {
    credentials('version: 1\nrefs: [unclosed-secret');
    expect(signIn()).toEqual({ key: true, account: true });
    rmSync(join(home, '.credentials.yaml'));
    mkdirSync(join(home, '.credentials.yaml'));
    expect(signIn()).toEqual({ key: true, account: true });
  });

  it('finds the key in the environment and in either .env file', () => {
    expect(signIn({ DEEPSEEK_API_KEY: 'fake' }).key).toBe(true);
    expect(signIn({ DEEPSEEK_API_KEY: '' }).key).toBe(false);
    for (const directory of [home, launchDirectory]) {
      const path = join(directory, '.env');
      for (const line of ['DEEPSEEK_API_KEY=fake', 'export DEEPSEEK_API_KEY = "fake"']) { writeFileSync(path, `OTHER=1\n${line}\n`); expect(signIn().key).toBe(true); }
      for (const line of ['DEEPSEEK_API_KEY=', 'DEEPSEEK_API_KEY=""', 'DEEPSEEK_API_KEY= # later', '# DEEPSEEK_API_KEY=fake', 'MY_DEEPSEEK_API_KEY=fake']) { writeFileSync(path, `${line}\nOTHER=1\n`); expect(signIn().key).toBe(false); }
      rmSync(path);
    }
  });
});
