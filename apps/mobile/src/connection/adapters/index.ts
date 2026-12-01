import type {
  AgentAdapter,
  ConnectionDescriptor,
  ConnectionRecord,
} from '@clawket/agent-protocol';

import { bridgeCapabilityStore } from '../registry/bridge-capability-store';
import type { GatewayClient } from '../protocol';
import type { ConnectionAdapterFactoryContext } from '../registry/connection-store';
import { HermesAdapter } from './hermes';
import { OpenClawAdapter } from './openclaw';
import { CodexAdapter } from './codex';
import { ClaudeCodeAdapter } from './claude-code';
import { DeepSeekHarnessAdapter } from './deepseek-harness';
import { PiAdapter } from './pi';
import { LocalModelAdapter } from './local-model';

type CreateConnectionAdapterOptions = ConnectionAdapterFactoryContext & Readonly<{
  gateway?: GatewayClient;
}>;

/**
 * The only backend dispatch point in the mobile runtime. UI consumers receive
 * AgentAdapter and capability metadata instead of selecting backend clients.
 */
export function createConnectionAdapter(
  record: Readonly<ConnectionRecord>,
  descriptor: ConnectionDescriptor,
  options: CreateConnectionAdapterOptions = {},
): AgentAdapter {
  const isFreeSlot = descriptor.isFreeSlot;
  switch (record.backendKind) {
    case 'claude-code': return new ClaudeCodeAdapter(record, { isFreeSlot, previouslyReady: options.previouslyReady });
    case 'deepseek-harness': return new DeepSeekHarnessAdapter(record, { isFreeSlot, previouslyReady: options.previouslyReady });
    case 'codex': return new CodexAdapter(record, { isFreeSlot, previouslyReady: options.previouslyReady });
    case 'pi': return new PiAdapter(record, { isFreeSlot, previouslyReady: options.previouslyReady });
    case 'local-model':
      return new LocalModelAdapter(record, { isFreeSlot });
    case 'openclaw':
      return new OpenClawAdapter(record, {
        isFreeSlot,
        gateway: options.gateway,
        onReconnect: options.onReconnect,
        loadBridgeCapabilityMode: () => bridgeCapabilityStore.get(record.id),
        onBridgeCapabilityMode: (mode) => bridgeCapabilityStore.set(record.id, mode),
      });
    case 'hermes':
      return new HermesAdapter(record, {
        isFreeSlot,
        gateway: options.gateway,
        onReconnect: options.onReconnect,
      });
    default:
      return assertNever(record.backendKind);
  }
}

function assertNever(value: never): never {
  throw new TypeError(`Unsupported backend kind: ${String(value)}`);
}

export { HermesAdapter } from './hermes';
export { OpenClawAdapter } from './openclaw';
