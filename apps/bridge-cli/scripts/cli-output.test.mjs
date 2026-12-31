// While the 4.0 engine is off, the CLI prints what 3.1.24 printed (docs/4.0/unified-architecture.md,
// sections 21 and 22). The expected text was recorded from the published package and is re-recorded
// only from it: `CLAWKET_BASELINE_PACKAGE=<unpacked @p697/clawket 3.1.24> npx vitest run scripts/cli-output.test.mjs`.
// A Bridge patch that changes this output on purpose edits the fixture by hand.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { assertEngineOff, verifyPackage } from "./verify-package.mjs";

const BASELINE_VERSION = "3.1.24";
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, "..");
const fixturePath = path.join(scriptDir, "fixtures", `cli-output-${BASELINE_VERSION}.txt`);
const preload = pathToFileURL(path.join(scriptDir, "fixtures", "canned-computer.mjs")).href;
const baselinePackage = process.env.CLAWKET_BASELINE_PACKAGE;
const buildEnv = { ...process.env, CLAWKET_ENGINE: "", CLAWKET_PACKAGE_DEFAULT_REGISTRY_URL: "https://registry.clawket.ai" };

const COMPUTERS = {
  "no Agent": [],
  OpenClaw: ["openclaw"],
  Hermes: ["hermes"],
  "OpenClaw and Hermes": ["openclaw", "hermes"],
};
const COMMANDS = ["pair", "pair --json", "status", "status --verbose", "doctor --verbose", "doctor --json", "update"];
const SCENARIOS = [
  { title: "no Agent: clawket help", agents: [], args: ["help"] },
  ...Object.entries(COMPUTERS).flatMap(([computer, agents]) => COMMANDS.map((command) => ({
    title: `${computer}: clawket ${command}`, agents, args: command.split(" "),
  }))),
  // The first pairing registers the computer and starts its Bridge.
  ...Object.entries(COMPUTERS).filter(([, agents]) => agents.length > 0).flatMap(([computer, agents]) => ["pair", "pair --json"].map((command) => ({
    title: `${computer}, never paired: clawket ${command}`, agents, paired: false, args: command.split(" "),
  }))),
  ...["en", "zh"].map((language) => ({
    title: `OpenClaw and Hermes: clawket pair --for-chat --lang ${language}`, agents: ["openclaw", "hermes"], args: ["pair", "--for-chat", "--lang", language],
  })),
];

let workspace;
let packageDirectory;
let version;

beforeAll(() => {
  // Inside node_modules, so that a copy anywhere below still finds the packages the bundle leaves out.
  mkdirSync(path.join(appDir, "node_modules"), { recursive: true });
  workspace = mkdtempSync(path.join(appDir, "node_modules", ".cli-output-"));
  packageDirectory = path.join(workspace, "package");
  const source = baselinePackage ? path.resolve(baselinePackage) : appDir;
  cpSync(path.join(source, "package.json"), path.join(packageDirectory, "package.json"));
  version = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8")).version;
  if (baselinePackage) {
    if (version !== BASELINE_VERSION) throw new Error(`The baseline is ${BASELINE_VERSION}, not ${version}`);
    cpSync(path.join(source, "dist"), path.join(packageDirectory, "dist"), { recursive: true });
    return;
  }
  const build = spawnSync(process.execPath, [path.join(scriptDir, "build-bundle.mjs"), "--out-dir", path.join(packageDirectory, "dist")], {
    encoding: "utf8", env: buildEnv,
  });
  if (build.status !== 0) throw new Error(build.stdout + build.stderr);
}, 120_000);

afterAll(() => rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

function writeHome(home, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(home, name)), { recursive: true });
    writeFileSync(path.join(home, name), typeof content === "string" ? content : JSON.stringify(content));
  }
}

function run({ agents, args, paired = true }) {
  const home = mkdtempSync(path.join(workspace, "home-"));
  // `update` would have to replace live processes, so it runs where the saved runtimes are stopped.
  const running = paired && args[0] !== "update";
  const times = { createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
  if (agents.includes("openclaw")) {
    writeHome(home, { ".openclaw/openclaw.json": { gateway: { port: 18789, auth: { mode: "token", token: "test" } } } });
    if (paired) writeHome(home, {
      ".clawket/bridge-cli.json": {
        serverUrl: "https://registry.clawket.ai", gatewayId: "gw_test", relaySecret: "test", relayUrl: "wss://relay.clawket.ai/ws",
        instanceId: "inst-test", displayName: "Test computer", ...times,
      },
      ...(running ? {
        ".clawket/bridge-service.json": { pid: 4101, startedAt: times.createdAt, capabilities: ["pairing.secure-short-code.v2", "bridge.capabilities.v2"] },
        ".config/systemd/user/ai.clawket.bridge.cli.service": "",
      } : {}),
    });
  }
  if (agents.includes("hermes")) {
    writeHome(home, { ".hermes/hermes-agent/README.md": "" });
    if (paired) writeHome(home, {
      ".clawket/hermes-bridge.json": { token: "test", port: 4319, host: "0.0.0.0", apiBaseUrl: "http://127.0.0.1:8642" },
      ".clawket/hermes-relay.json": {
        serverUrl: "https://hermes-registry.clawket.ai", bridgeId: "hbg_test", relaySecret: "test", relayUrl: "wss://hermes-relay.clawket.ai/ws",
        instanceId: "hermes-test", displayName: "Hermes", ...times,
      },
    });
  }
  writeHome(home, { "npm-cli.js": "" });
  const result = spawnSync(process.execPath, [path.join(packageDirectory, "dist", "index.js"), ...args], {
    cwd: home,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      HOME: home, USERPROFILE: home, PATH: "", TZ: "UTC", SystemRoot: process.env.SystemRoot ?? "",
      NODE_OPTIONS: `--import=${preload}`, NODE_NO_WARNINGS: "1", npm_execpath: path.join(home, "npm-cli.js"),
      // The user's environment cannot turn the engine on: only a build can.
      CLAWKET_ENGINE: "1",
      CLAWKET_TEST_COMPUTER: JSON.stringify({ agents, running, packageDirectory, version }),
    },
  });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stderr: normalize(result.stderr, home),
    text: `${normalize(result.stdout, home)}${result.stderr ? `[stderr]\n${normalize(result.stderr, home)}` : ""}[exit ${result.status}]\n`,
  };
}

/** Leaves only what depends on the CLI: no temporary paths, version, local time or random pairing code. */
function normalize(text, home) {
  return text
    .replaceAll("\r\n", "\n")
    .replaceAll(JSON.stringify(home).slice(1, -1), "~")
    .replaceAll(home, "~")
    .replace(/~[^\s",)]*/g, (file) => file.replace(/\\+/g, "/"))
    .replaceAll(version, "<version>")
    .replace(/^Expires: .*$/gm, "Expires: <time>")
    .replace(/#k=[^&\s"]+&c=/g, "#k=<key>&c=")
    .replace(/&c=\d{6}\b/g, "&c=<code>")
    .replace(/(this code in the Clawket app: |输入配对码：)\d{6}\b/g, "$1<code>")
    .replace(/(Pairing code: |"pairingCode": ")\d{6}\b/g, "$1<code>");
}

function readFixture() {
  const [preamble, ...sections] = readFileSync(fixturePath, "utf8").replaceAll("\r\n", "\n").split(/^=== /m);
  if (preamble) throw new Error("The recorded output must start with a section");
  return new Map(sections.map((section) => {
    const end = section.indexOf("\n");
    return [section.slice(0, end), section.slice(end + 1)];
  }));
}

if (baselinePackage) {
  it(`records the output of ${BASELINE_VERSION}`, () => {
    writeFileSync(fixturePath, SCENARIOS.map((scenario) => `=== ${scenario.title}\n${run(scenario).text}`).join(""));
  }, 300_000);
} else {
  it("compares every recorded command", () => {
    expect([...readFixture().keys()]).toEqual(SCENARIOS.map(({ title }) => title));
    console.log(`Comparing ${SCENARIOS.length} commands with ${BASELINE_VERSION}`);
  });

  it.each(SCENARIOS)("$title prints what 3.1.24 printed", (scenario) => {
    expect(run(scenario).text).toBe(readFixture().get(scenario.title));
  }, 60_000);

  it.each(["link", "engine", "open"])("clawket %s is not available", (command) => {
    const result = run({ agents: ["openclaw", "hermes"], args: [command, "--json"] });
    expect(result).toMatchObject({ status: 1, stderr: `clawket ${command} is not available in this version.\n` });
  }, 60_000);

  it("carries the build value where the package check reads it", () => {
    const bundle = readFileSync(path.join(packageDirectory, "dist", "index.js"), "utf8");
    const line = 'var CLAWKET_ENGINE = "0";';
    expect(() => assertEngineOff(bundle)).not.toThrow();
    for (const odd of ["", line + "\n" + line, line.replace('"0"', '"1"'), line.replace('"0"', '""'), line.replace('"0"', "process.env.CLAWKET_ENGINE")]) {
      expect(() => assertEngineOff(bundle.replace(line, odd))).toThrow(/Refusing to publish/);
    }
  });

  it("lets the package check pass this build and refuse the same build with the engine on", async () => {
    await expect(verifyPackage({ packageDirectory, env: buildEnv })).resolves.toMatchObject({ files: ["dist/engine.js", "dist/index.js", "package.json"] });

    const broken = path.join(workspace, "engine-broken");
    cpSync(packageDirectory, broken, { recursive: true });
    const engine = path.join(broken, "dist", "engine.js");
    const content = readFileSync(engine, "utf8");
    writeFileSync(engine, content.replace(/clawket-build-provenance-sha256:[a-f0-9]+/, "clawket-build-provenance-sha256:" + "0".repeat(64)));
    await expect(verifyPackage({ packageDirectory: broken, env: buildEnv })).rejects.toThrow(/stale bundle/);
    writeFileSync(engine, "");
    await expect(verifyPackage({ packageDirectory: broken, env: buildEnv })).rejects.toThrow(/provenance marker/);
    rmSync(engine);
    await expect(verifyPackage({ packageDirectory: broken, env: buildEnv })).rejects.toThrow(/without dist\/engine.js/);

    const engineOn = path.join(workspace, "engine-on");
    cpSync(packageDirectory, engineOn, { recursive: true });
    const bundle = readFileSync(path.join(packageDirectory, "dist", "index.js"), "utf8");
    writeFileSync(path.join(engineOn, "dist", "index.js"), bundle.replace('var CLAWKET_ENGINE = "0";', 'var CLAWKET_ENGINE = "1";'));
    await expect(verifyPackage({ packageDirectory: engineOn, env: buildEnv })).rejects.toThrow(/CLAWKET_ENGINE is "1"/);
  }, 60_000);
}
