// Preloaded by cli-output.test.mjs into the CLI and into every CLI it starts: a Linux computer
// whose processes, service manager, network and npm answer from here. Only HOME is real.
// An Agent that is not installed has no process, port or service here either.
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs, { appendFileSync, cpSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { PassThrough } from "node:stream";

const { agents, running, packageDirectory, version } = JSON.parse(process.env.CLAWKET_TEST_COMPUTER);
const GATEWAY_PORT = 18789;
const EXPIRES = "2030-01-01T00:00:00.000Z";
const OPENCLAW_SERVICE = "4101 node /opt/@p697/clawket/dist/index.js run --service";
const HERMES_BRIDGE = "4102 node /opt/@p697/clawket/dist/index.js hermes run";
const HERMES_RELAY = "4103 node /opt/@p697/clawket/dist/index.js hermes relay run";
const RUNTIMES = { openclaw: [OPENCLAW_SERVICE], hermes: [HERMES_BRIDGE, HERMES_RELAY] };
const processes = running ? agents.flatMap((agent) => RUNTIMES[agent]) : [];

Object.defineProperty(process, "platform", { value: "linux" });

// This computer ends user services at logout, whatever the one running the test does.
const realExistsSync = fs.existsSync;
fs.existsSync = (file) => !String(file).replaceAll("\\", "/").startsWith("/var/lib/systemd/linger") && realExistsSync(file);

process.kill = (pid, signal) => {
  if (signal === 0 && processes.some((line) => line.startsWith(`${pid} `))) return true;
  throw Object.assign(new Error(`kill ${pid}`), { code: "ESRCH" });
};

childProcess.execFileSync = (file) => {
  if (file === "ps") return processes.join("\n");
  if (["sh", "systemctl", "crontab"].includes(file)) return "";
  throw new Error(`Unexpected command: ${file}`);
};

const realSpawn = childProcess.spawn;
childProcess.spawn = (file, args, options) => {
  if (file !== process.execPath) throw new Error(`Unexpected process: ${file}`);
  if (args[1] === "hermes") return startHermes(args[2] === "relay" ? HERMES_RELAY : HERMES_BRIDGE);
  const prefix = args.indexOf("--prefix");
  if (prefix < 0) return realSpawn(file, args, options);
  // `npm install` of a release puts the package under test there.
  cpSync(packageDirectory, path.join(args[prefix + 1], "node_modules/@p697/clawket"), { recursive: true });
  const npm = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  setImmediate(() => npm.emit("exit", 0));
  return npm;
};

/** The first pairing starts both Hermes runtimes and waits for the relay's log line. */
function startHermes(runtime) {
  processes.push(runtime);
  if (runtime === HERMES_RELAY) {
    appendFileSync(path.join(process.env.HOME, ".clawket/logs/hermes-relay.log"), `[${Date.now()}] [status] relay=up bridge=up\n`);
  }
  return Object.assign(new EventEmitter(), { unref() {} });
}

net.Socket.prototype.connect = function connect(port) {
  process.nextTick(() => (agents.includes("openclaw") && port === GATEWAY_PORT
    ? this.emit("connect")
    : this.destroy(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }))));
  return this;
};

const OPENCLAW_CODE = {
  gatewayId: "gw_test", relayUrl: "wss://relay.clawket.ai/ws", accessCode: "ABC234", accessCodeExpiresAt: EXPIRES, displayName: "Test computer",
};
const HERMES_CODE = {
  bridgeId: "hbg_test", relayUrl: "wss://hermes-relay.clawket.ai/ws", accessCode: "DEF567", accessCodeExpiresAt: EXPIRES, displayName: "Hermes",
};
const ANSWERS = {
  "https://registry.clawket.ai/v1/pair/register": { ...OPENCLAW_CODE, relaySecret: "test" },
  "https://registry.clawket.ai/v1/pair/access-code": OPENCLAW_CODE,
  "https://registry.clawket.ai/v1/pair/session": {
    sessionId: `ps_${"0".repeat(64)}`, pairingUrl: "https://pair.example.test/p/test", expiresAt: EXPIRES, capabilities: ["pairing.secure-short-code.v2"],
  },
  "https://hermes-registry.clawket.ai/v1/hermes/pair/register": { ...HERMES_CODE, relaySecret: "test" },
  "https://hermes-registry.clawket.ai/v1/hermes/pair/access-code": HERMES_CODE,
  "https://hermes-registry.clawket.ai/v1/pair/session": {
    sessionId: `ps_${"1".repeat(64)}`, pairingUrl: "https://hermes-pair.example.test/p/test", expiresAt: EXPIRES, capabilities: [],
  },
  "https://hermes-relay.clawket.ai/v1/internal/hermes/bridge-status": { hasBridge: true },
  "https://registry.npmjs.org/@p697%2fclawket/latest": { name: "@p697/clawket", version, clawket: { updateProtocol: 1 } },
};
const HERMES_HEALTH = { ok: true, running: true, hermesApiReachable: true, capabilities: ["bridge.capabilities.v2"] };
globalThis.fetch = async (input) => {
  const { origin, pathname } = new URL(input);
  const answer = origin + pathname === "http://127.0.0.1:4319/health"
    ? processes.includes(HERMES_BRIDGE) && HERMES_HEALTH
    : ANSWERS[origin + pathname];
  if (!answer) throw new TypeError(`Unexpected request: ${origin}${pathname}`);
  return Response.json(answer);
};

syncBuiltinESMExports();
