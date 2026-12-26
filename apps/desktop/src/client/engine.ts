import { startLocalEngine } from '@clawket/engine';
import { engineMode } from '@clawket/engine/client';

// Only the child itself runs as Node. The engine resolves a clean user environment for each Agent.
delete process.env.ELECTRON_RUN_AS_NODE;
if (engineMode() !== 'off') {
  const engine = await startLocalEngine({
    by: 'desktop', version: process.argv[2] ?? 'unknown',
    relay: { as: 'production', origin: 'https://link.clawket.ai' },
  });
  if (engine) {
    const stop = () => { void engine.stop(); };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    process.on('disconnect', stop);
    await engine.ended;
  }
}
if (process.connected) process.disconnect?.();
