import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentId } from '@clawket/inbox';
import type { Backend } from './backend';
import { ClaudeCode } from './claude/backend';
import { Codex } from './codex/backend';
import { DeepSeek } from './deepseek/backend';
import { Hermes } from './hermes/backend';
import { OpenClaw } from './openclaw/backend';
import { Pi } from './pi/backend';
import { userEnvironment } from './platform';
import { Projects } from './projects';
import { serve, type ServeParts } from './serve';
import { startEngine, type Engine, type EngineOptions } from './start';

export interface LocalEngineOptions extends Pick<EngineOptions, 'home' | 'by' | 'after'>, Pick<ServeParts, 'relay' | 'addresses' | 'proxy'> {
  /** Version of the calling product, for honest identification to the Agents. */
  version: string;
  project?: string;
  user?: string;
  env?: NodeJS.ProcessEnv;
  log?: ServeParts['log'];
  /** For an isolated host or a test. The usual host knows every local Agent. */
  agents?: readonly AgentId[];
}

/** Installation discovery and state files belong only to the process that actually acquired the engine. */
export function startLocalEngine(options: LocalEngineOptions): Promise<Engine | undefined> {
  const { by, after, home, relay, addresses, proxy, version, agents, user = homedir(), log = () => {} } = options;
  return startEngine({
    by, home, after,
    serve: async opened => {
      const folder = opened.home;
      const env = options.env ?? await userEnvironment();
      const project = options.project ?? join(user, 'Clawket', 'Chats');
      const backends: Backend[] = [];
      const add = (agent: AgentId, create: () => Backend): void => {
        if (agents && !agents.includes(agent)) return;
        try { backends.push(create()); }
        catch { log({ agent, command: 'start', error: 'unavailable' }); }
      };
      const coding = () => {
        mkdirSync(project, { recursive: true, mode: 0o700 });
        return { folder, project, env };
      };
      add('openclaw', () => new OpenClaw({ folder, version }));
      add('hermes', () => new Hermes({ folder, env, user }));
      add('codex', () => new Codex(coding()));
      add('claude-code', () => new ClaudeCode({ ...coding(), version }));
      add('pi', () => new Pi(coding()));
      add('deepseek-harness', () => new DeepSeek({ ...coding(), home: env.DSH_HOME }));
      return serve(opened, { user, backends, places: new Projects(user, project), relay, addresses, proxy, log });
    },
  });
}
