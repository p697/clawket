import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const dir = fileURLToPath(new URL("..", import.meta.url));
// Keep ESM resolution next to this workspace's production dependencies.
const copy = mkdtempSync(join(dir, ".engine-test-"));
const home = mkdtempSync(join(tmpdir(), "clawket-cli-"));
const dist = join(copy, "dist");
const engine = join(dist, "engine.js");
const env = {
  HOME: home, USERPROFILE: home, PATH: "", SystemRoot: process.env.SystemRoot ?? "",
  NODE_OPTIONS: "--import=" + new URL("./fixtures/canned-computer.mjs", import.meta.url).href,
  CLAWKET_TEST_COMPUTER: JSON.stringify({ agents: [], running: false, packageDirectory: copy, version: "3.1.24" }),
  CLAWKET_ENGINE: "0", CLAWKET_ENGINE_HOME: join(home, "engine"), NODE_NO_WARNINGS: "1",
};
function cli(...args) {
  return spawnSync(process.execPath, [join(dist, "index.js"), ...args], { encoding: "utf8", cwd: home, env, timeout: 15_000 });
}
beforeAll(() => {
  cpSync(join(dir, "package.json"), join(copy, "package.json"));
  const built = spawnSync(process.execPath, [join(dir, "scripts/build-bundle.mjs"), "--out-dir", dist], {
    encoding: "utf8", env: { ...process.env, CLAWKET_ENGINE: "1" },
  });
  if (built.status !== 0) throw new Error(built.stdout + built.stderr);
}, 60_000);
afterAll(() => {
  for (const path of [home, copy]) rmSync(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
});

it("enables only this build, reads status without starting anything and keeps disabled engines off", () => {
  expect(cli("help").stdout).toContain("clawket engine");
  const status = cli("engine", "status", "--json");
  expect(status.stderr).toBe("");
  expect(JSON.parse(status.stdout)).toMatchObject({ mode: "stopped", running: false });
  expect(cli("engine", "off").status).toBe(0);
  expect(cli("link").stderr).toContain("disabled");
  expect(cli("open").stderr).toContain("disabled");
  expect(cli("engine", "reset").stderr).toContain("--yes");
  expect(JSON.parse(cli("engine", "status", "--json").stdout)).toMatchObject({ mode: "off", running: false });
}, 30_000);

it("can still run the old CLI when its sibling fails to load", () => {
  const original = readFileSync(engine);
  try {
    writeFileSync(engine, "throw new Error('broken engine');");
    expect(cli("engine", "status").status).toBe(1);
    expect(cli("pair", "--help").stdout).toContain("clawket pair");
    // The 3.x CLI reports an unpaired computer with exit 1 and a structured summary.
    const status = cli("status", "--json");
    expect(status.stderr).toBe("");
    expect(status.status).toBe(1);
    expect(JSON.parse(status.stdout).summary.overall).toBe("missing");
    expect(cli("engine", "run", "--help").stdout).toContain("clawket link");
  } finally { writeFileSync(engine, original); }
}, 30_000);
