import { useEffect } from 'react';
import type { AgentAdapter } from '@clawket/agent-protocol';
import { getConnectionRuntime, type ConnectionRuntimeSnapshot } from '../connection';
import { shouldStartNodeSidecar, type NodeCapabilityToggles } from '../services/node-capabilities';
import type { NodeClient } from '../services/node-client';
import { dispatchNodeInvoke } from '../services/node-invoke-dispatcher';
import { StorageService } from '../services/storage';

function resolveNodeInvokeSource(req: {
  source?: string;
  sessionKey?: string;
  requestedByDeviceId?: string;
  requestedByClientId?: string;
  requestedByConnId?: string;
}): string {
  if (req.source?.trim()) return req.source.trim();
  if (req.sessionKey?.trim()) return `session:${req.sessionKey.trim()}`;
  if (req.requestedByClientId?.trim()) return `client:${req.requestedByClientId.trim()}`;
  if (req.requestedByDeviceId?.trim()) return `device:${req.requestedByDeviceId.trim()}`;
  if (req.requestedByConnId?.trim()) return `conn:${req.requestedByConnId.trim()}`;
  return 'gateway';
}

/** Runs this phone as a node of the connection in use and answers its invokes. */
export function useNodeSidecar({ nodeClient, connections, activeAdapter, nodeEnabled, nodeCapabilityToggles }: Readonly<{
  nodeClient: NodeClient;
  connections: ConnectionRuntimeSnapshot;
  activeAdapter: AgentAdapter | null;
  nodeEnabled: boolean;
  nodeCapabilityToggles: NodeCapabilityToggles;
}>): void {
  // The node sidecar receives a defensive credential clone from the registry;
  // credentials never enter the React connection snapshot.
  useEffect(() => {
    let cancelled = false;
    nodeClient.setCapabilityToggles(nodeCapabilityToggles);
    nodeClient.disconnect();
    nodeClient.configure(null);

    const connectionId = connections.activeConnectionId;
    if (!connectionId || !shouldStartNodeSidecar({
      activeConnectionId: connectionId,
      activeState: connections.activeState,
      nodeEnabled,
      supportsNodes: activeAdapter?.capabilities.nodes === true,
    })) {
      return () => {
        cancelled = true;
        nodeClient.disconnect();
      };
    }

    void getConnectionRuntime().getRuntimeConnectionRecord(connectionId)
      .then((record) => {
        if (cancelled) return;
        nodeClient.configure(record);
        nodeClient.connect();
      })
      .catch(() => {
        if (cancelled) return;
        nodeClient.configure(null);
        nodeClient.disconnect();
      });

    return () => {
      cancelled = true;
      nodeClient.disconnect();
    };
  }, [
    activeAdapter,
    connections.activeConnectionId,
    connections.activeState,
    connections.connectionsRevision,
    nodeCapabilityToggles,
    nodeClient,
    nodeEnabled,
  ]);

  // NodeClient invoke dispatch
  useEffect(() => {
    const off = nodeClient.on('invokeRequest', (req) => {
      void (async () => {
        const result = await dispatchNodeInvoke(req.command, req.params, nodeCapabilityToggles);
        nodeClient.sendInvokeResult(req.id, result);
        void StorageService.appendNodeInvokeAudit({
          id: `${req.id}:${Date.now()}`,
          nodeId: req.nodeId,
          command: req.command,
          source: resolveNodeInvokeSource(req),
          timestampMs: Date.now(),
          result: result.ok ? 'success' : 'error',
          ...(result.ok
            ? {}
            : {
              errorCode: result.error.code,
              errorMessage: result.error.message,
            }),
        });
      })();
    });
    return off;
  }, [nodeClient, nodeCapabilityToggles]);
}
