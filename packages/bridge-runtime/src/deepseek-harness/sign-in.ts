import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument } from 'yaml';

/** Which of dsh's two DeepSeek routes has a credential. */
export interface DshSignIn { key: boolean; account: boolean }

const KEY_REF = 'DEEPSEEK_API_KEY';
const ACCOUNT_RECORD = 'deepseek-account-platform/default';
/** An assignment with a value; `KEY=`, `KEY=""` and `KEY= # note` are empty, as they are for dsh. */
const DOTENV_KEY = /^[ \t]*(?:export[ \t]+)?DEEPSEEK_API_KEY[ \t]*=[ \t]*(?!(?:""|''|``)?[ \t\r]*(?:#|$))\S/m;

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** `undefined` when the file exists but cannot be read. */
function read(path: string): string | undefined {
  try { return readFileSync(path, 'utf8'); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? '' : undefined; }
}

function stored(text: string | undefined): DshSignIn {
  const unknown = { key: true, account: true };
  if (text === undefined) return unknown;
  let root: unknown;
  // The parser quotes the source in its errors, so none is thrown or logged.
  try {
    const document = parseDocument(text, { prettyErrors: false, logLevel: 'silent' });
    if (document.errors.length) return unknown;
    root = document.toJS();
  } catch { return unknown; }
  if (root === null || root === undefined) return { key: false, account: false };
  if (!object(root)) return unknown;
  // dsh migrates the unversioned layout, whose references sit at the root.
  const refs = 'version' in root ? root.refs : root;
  return { key: object(refs) && Object.hasOwn(refs, KEY_REF), account: object(root.records) && Object.hasOwn(root.records, ACCOUNT_RECORD) };
}

/**
 * Whether dsh has an API key and an account sign-in, looking where dsh looks:
 * its credentials file, the inherited environment, then `.env` in the launch
 * directory and in `$DSH_HOME`. Only presence leaves this function; values are
 * never returned or logged. A file that cannot be read counts as having both.
 */
export function dshSignIn(options: { home: string; env: NodeJS.ProcessEnv; launchDirectory: string }): DshSignIn {
  const credentials = stored(read(join(options.home, '.credentials.yaml')));
  return {
    key: credentials.key || !!options.env[KEY_REF] || [options.launchDirectory, options.home].some(directory => {
      const text = read(join(directory, '.env'));
      return text === undefined || DOTENV_KEY.test(text);
    }),
    account: credentials.account,
  };
}

export const sameSignIn = (a: DshSignIn | undefined, b: DshSignIn): boolean => a?.key === b.key && a.account === b.account;
