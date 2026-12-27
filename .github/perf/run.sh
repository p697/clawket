#!/bin/bash
set -euo pipefail
case "$1" in
  mobile)
    cat .github/perf/cache >> apps/mobile/src/services/chat-cache.test.ts
    cat .github/perf/phone >> apps/mobile/src/connection/live-connections.test.ts
    cat .github/perf/scan >> apps/mobile/src/contexts/GatewayScannerContext.test.tsx
    cd apps/mobile
    npx jest --runInBand --runTestsByPath src/services/chat-cache.test.ts src/connection/live-connections.test.ts src/contexts/GatewayScannerContext.test.tsx -t 'Catalog benchmark' --testTimeout=60000
    ;;
  wire)
    cat .github/perf/loopback >> apps/mobile/src/connection/protocol/gateway-client.recorded.test.ts
    cd apps/mobile
    npx jest --runInBand --runTestsByPath src/connection/protocol/gateway-client.recorded.test.ts -t "Catalog benchmark WebSocket" --testTimeout=90000
    ;;
  bridge)
    cat .github/perf/codex >> packages/bridge-runtime/src/codex/engine-hooks.test.ts
    cat .github/perf/hermes >> packages/bridge-runtime/src/hermes/native-sessions.test.ts
    cd packages/bridge-runtime
    npx vitest run src/codex/engine-hooks.test.ts src/hermes/native-sessions.test.ts --no-file-parallelism --maxWorkers=1 --testTimeout=60000 -t 'Catalog benchmark'
    ;;
  page)
    cp .github/perf/page packages/ui/tests/browser/perf.check.mjs
    xvfb-run -a -s "-screen 0 900x1000x24" npm run ui:test:browser -- perf --shots="$OUT"
    ;;
esac
