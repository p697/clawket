import { spawnSync } from "node:child_process";
import { existsSync, renameSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { loadBridgeCliEnv } from "./load-env.mjs";
import {
  computeCliBuildProvenance,
  readEngineSwitch,
  stampBundleBuildProvenance,
} from "./verify-package.mjs";

loadBridgeCliEnv();

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, "..");
const rootDir = path.resolve(appDir, "..", "..");
// Tests build a copy of their own: a running Bridge may be using dist.
const { values: options } = parseArgs({ options: { "out-dir": { type: "string" } } });
const outDir = path.resolve(options["out-dir"] ?? path.join(appDir, "dist"));

function readOptionalEnv(name) {
  return process.env[name]?.trim() ?? "";
}

const packagedRegistryUrl = readOptionalEnv("CLAWKET_PACKAGE_DEFAULT_REGISTRY_URL");

const args = [
  "apps/bridge-cli/src/index.ts",
  "apps/bridge-cli/src/engine.ts",
  "--no-splitting",
  ...["@clawket/engine", "@clawket/link", "@clawket/inbox", "@clawket/agent-protocol", "@noble/curves", "@noble/hashes", "@noble/ciphers", "zod"].flatMap(name => ["--no-external", name]),
  "--format",
  "esm",
  "--platform",
  "node",
  "--target",
  "node20",
  "--clean",
  "--out-dir",
  outDir,
  "--no-external",
  "@clawket/bridge-core",
  "--no-external",
  "@clawket/bridge-runtime",
  "--external",
  "qrcode",
  "--external",
  "@anthropic-ai/claude-agent-sdk",
  "--external",
  "https-proxy-agent",
  "--external",
  "ws",
  "--external",
  "qrcode-terminal",
  "--external",
  "tweetnacl",
  "--external",
  "yaml",
  `--define.process.env.CLAWKET_PACKAGE_DEFAULT_REGISTRY_URL=${JSON.stringify(packagedRegistryUrl)}`,
  `--define.process.env.CLAWKET_ENGINE=${JSON.stringify(readEngineSwitch())}`,
];

const require = createRequire(import.meta.url);
const tsupEntry = path.join(path.dirname(require.resolve('tsup/package.json')), 'dist', 'cli-default.js');
const result = spawnSync(process.execPath, [tsupEntry, ...args], {
  stdio: "inherit",
  env: process.env,
  cwd: rootDir,
  windowsHide: true,
});

if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

const provenance = await computeCliBuildProvenance({ repositoryRoot: rootDir });
for (const name of ["index", "engine"]) {
  const mjs = path.join(outDir, name + ".mjs");
  const js = path.join(outDir, name + ".js");
  if (existsSync(mjs)) renameSync(mjs, js);
  const bundle = await readFile(js, "utf8");
  await writeFile(js, stampBundleBuildProvenance(bundle, provenance.digest), "utf8");
}
