// Preloaded by cli-output.test.mjs into the CLI and into every CLI it starts: a Linux computer
// whose processes, service manager, network and npm answer from here. Only HOME is real.
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { cpSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { PassThrough } from "node:stream";

const { running, packageDirectory, version } = JSON.parse(process.env.CLAWKET_TEST_COMPUTER);
const GATEWAY_PORT = 18789;
const EXPIRES = "2030-01-01T00:00:00.000Z";
const PROCESSES = running ? [
  "4101 node /opt/@p697/clawket/dist/index.js run --service",
  "4102 node /opt/@p697/clawket/dist/index.js hermes run",
  "4103 node /opt/@p697/clawket/dist/index.js hermes relay run",
] : [];

Object.defineProperty(process, "platform", { value: "linux" });

process.kill = (pid, signal) => {
  if (signal === 0 && PROCESSES.some((line) => line.startsWith(`${pid} `))) return true;
  throw Object.assign(new Error(`kill ${pid}`), { code: "ESRCH" });
};

childProcess.execFileSync = (file) => {
  if (file === "ps") return PROCESSES.join("\n");
  if (["sh", "systemctl", "crontab"].includes(file)) return "";
  throw new Error(`Unexpected command: ${file}`);
};

const realSpawn = childProcess.spawn;
childProcess.spawn = (file, args, options) => {
  if (file !== process.execPath) throw new Error(`Unexpected process: ${file}`);
  const prefix = args.indexOf("--prefix");
  if (prefix < 0) return realSpawn(file, args, options);
  // `npm install` of a release puts the package under test there.
  cpSync(packageDirectory, path.join(args[prefix + 1], "node_modules/@p697/clawket"), { recursive: true });
  const npm = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  setImmediate(() => npm.emit("exit", 0));
  return npm;
};

net.Socket.prototype.connect = function connect(port) {
  process.nextTick(() => (running && port === GATEWAY_PORT
    ? this.emit("connect")
    : this.destroy(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }))));
  return this;
};

const ANSWERS = {
  "https://registry.clawket.ai/v1/pair/access-code": {
    gatewayId: "gw_test", relayUrl: "wss://relay.clawket.ai/ws", accessCode: "ABC234", accessCodeExpiresAt: EXPIRES, displayName: "Test computer",
  },
  "https://registry.clawket.ai/v1/pair/session": {
    sessionId: `ps_${"0".repeat(64)}`, pairingUrl: "https://pair.example.test/p/test", expiresAt: EXPIRES, capabilities: ["pairing.secure-short-code.v2"],
  },
  "https://hermes-registry.clawket.ai/v1/hermes/pair/access-code": {
    bridgeId: "hbg_test", relayUrl: "wss://hermes-relay.clawket.ai/ws", accessCode: "DEF567", accessCodeExpiresAt: EXPIRES, displayName: "Hermes",
  },
  "https://hermes-relay.clawket.ai/v1/internal/hermes/bridge-status": { hasBridge: true },
  "https://registry.npmjs.org/@p697%2fclawket/latest": { name: "@p697/clawket", version, clawket: { updateProtocol: 1 } },
  ...(running ? {
    "http://127.0.0.1:4319/health": { ok: true, running: true, hermesApiReachable: true, capabilities: ["bridge.capabilities.v2"] },
  } : {}),
};
globalThis.fetch = async (input) => {
  const { origin, pathname } = new URL(input);
  const answer = ANSWERS[origin + pathname];
  if (!answer) throw new TypeError(`Unexpected request: ${origin}${pathname}`);
  return Response.json(answer);
};

syncBuiltinESMExports();
