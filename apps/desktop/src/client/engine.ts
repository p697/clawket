import { startLocalEngine } from '@clawket/engine';
import { engineMode } from '@clawket/engine/client';

declare const CLAWKET_PACKAGE_SMOKE: boolean;
declare const CLAWKET_PREVIEW_RELAY: string;

// Only the child itself runs as Node. The engine resolves a clean user environment for each Agent.
delete process.env.ELECTRON_RUN_AS_NODE;
if (engineMode() !== 'off') {
  const engine = await startLocalEngine({
    by: 'desktop', version: process.argv[2] ?? 'unknown',
    ...(CLAWKET_PACKAGE_SMOKE ? { env: {}, agents: [], addresses: async () => [], proxy: async () => undefined } : {}),
    relay: CLAWKET_PREVIEW_RELAY ? { as: { origin: CLAWKET_PREVIEW_RELAY }, origin: CLAWKET_PREVIEW_RELAY }
      : { as: 'production', origin: 'https://link.clawket.ai' },
  });
  if (engine) {
    const stop = () => { void engine.stop(); };
    if (process.connected) process.send?.('owner');
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    process.on('disconnect', stop);
    if (!process.connected) stop();
    await engine.ended;
  }
}
if (process.connected) process.disconnect?.();
