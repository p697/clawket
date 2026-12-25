import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isJson, type Json } from './store/files';

/** The engine's folder. One folder is one engine. */
export const engineHome = (env: NodeJS.ProcessEnv = process.env): string =>
  env.CLAWKET_ENGINE_HOME || join(homedir(), '.clawket', 'engine');

export const isNonce = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

/** For the small files that say who runs. Whatever cannot be read counts as not there. */
export function readFields(path: string): Json | undefined {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return isJson(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

export const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
