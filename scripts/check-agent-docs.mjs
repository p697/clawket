#!/usr/bin/env node

import { existsSync, lstatSync, readFileSync, readlinkSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IGNORED_DIRECTORIES = new Set(['.git', '.build', 'node_modules', 'build', 'dist']);
// Codex stops reading project instructions at 32 KiB across the root and workspace files.
export const MAX_INSTRUCTION_BYTES = 32 * 1024;
const GENERATED_NATIVE_DIRECTORIES = new Set(['apps/mobile/ios', 'apps/mobile/android']);

export function shouldScanAgentDirectory(repositoryRelativePath) {
  const normalized = repositoryRelativePath.replaceAll('\\', '/');
  return !IGNORED_DIRECTORIES.has(normalized.split('/').at(-1))
    && !GENERATED_NATIVE_DIRECTORIES.has(normalized);
}

function discoverAgentPaths(root, directory = root, paths = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const child = join(directory, entry.name);
      if (shouldScanAgentDirectory(relative(root, child))) {
        discoverAgentPaths(root, child, paths);
      }
      continue;
    }
    if (entry.name === 'AGENTS.md') paths.push(relative(root, join(directory, entry.name)).replaceAll('\\', '/'));
  }
  return paths.sort();
}

const headings = (content) => content.match(/^## .+$/gm) ?? [];

/** Every docs/rules topic is listed by its AGENTS.md, every listed topic exists, and no section is written twice. */
export function validateRuleTopics({ agentPath, content, topics = [] }) {
  const failures = [];
  const linked = new Set([...content.matchAll(/\]\((docs\/rules\/[^)#]+\.md)(?:#[^)]*)?\)/g)].map((match) => match[1]));
  const present = new Set(topics.map((topic) => topic.path));
  for (const path of present) if (!linked.has(path)) failures.push(`${agentPath}: ${path} is not listed`);
  for (const path of linked) if (!present.has(path)) failures.push(`${agentPath}: ${path} does not exist`);
  const seen = new Map(headings(content).map((heading) => [heading, 'AGENTS.md']));
  for (const topic of topics) {
    if (!topic.content.trim()) failures.push(`${agentPath}: ${topic.path} is empty`);
    for (const target of topic.brokenLinks ?? []) failures.push(`${agentPath}: ${topic.path} links to missing ${target}`);
    for (const heading of headings(topic.content)) {
      if (seen.has(heading)) failures.push(`${agentPath}: "${heading}" is in both ${seen.get(heading)} and ${topic.path}`);
      else seen.set(heading, topic.path);
    }
  }
  return failures;
}

function readRuleTopics(directory) {
  const rules = join(directory, 'docs/rules');
  if (!existsSync(rules)) return [];
  return readdirSync(rules).filter((name) => name.endsWith('.md')).sort().map((name) => {
    const content = readFileSync(join(rules, name), 'utf8');
    const brokenLinks = [...content.matchAll(/\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g)]
      .map((match) => match[1])
      .filter((target) => !/^[a-z]+:/i.test(target) && !existsSync(resolve(rules, decodeURI(target))));
    return { path: `docs/rules/${name}`, content, brokenLinks };
  });
}

export function validateAgentDocRecords(records) {
  const failures = [];

  for (const record of records) {
    if (record.claudeKind !== 'symlink') {
      failures.push(`${record.agentPath}: CLAUDE.md must be a symlink, got ${record.claudeKind}`);
    } else if (record.claudeTarget !== 'AGENTS.md') {
      failures.push(`${record.agentPath}: CLAUDE.md must target AGENTS.md, got ${record.claudeTarget}`);
    }
  }

  const root = records.find((record) => record.agentPath === 'AGENTS.md');
  const mobile = records.find((record) => record.agentPath === 'apps/mobile/AGENTS.md');
  if (!root) failures.push('root AGENTS.md was not discovered');
  if (!mobile) failures.push('apps/mobile/AGENTS.md was not discovered');

  if (root) {
    if (!root.content.includes('AGENTS.md` is the only authored instruction source')) {
      failures.push('root AGENTS.md does not define the canonical AGENTS/CLAUDE source rule');
    }
    const rootBytes = Buffer.byteLength(root.content);
    for (const record of records) {
      const bytes = record === root ? rootBytes : rootBytes + Buffer.byteLength(record.content);
      if (bytes > MAX_INSTRUCTION_BYTES) {
        failures.push(`${record.agentPath}: ${bytes} bytes with the root file; the limit is ${MAX_INSTRUCTION_BYTES}. Move detail into docs/rules/`);
      }
    }
  }

  for (const record of records) failures.push(...validateRuleTopics(record));

  if (mobile) {
    const requiredReferences = [
      'src/features/app-updates/releases.ts',
      'docs/design-system.md',
      'docs/engineering-baseline.md',
      '@react-navigation/bottom-tabs',
      '`openclaw` or `hermes`',
    ];
    for (const reference of requiredReferences) {
      if (!mobile.content.includes(reference)) {
        failures.push(`apps/mobile/AGENTS.md is missing current reference: ${reference}`);
      }
    }
    if (mobile.content.includes('src/features/app-updates/currentAnnouncement.ts')) {
      failures.push('apps/mobile/AGENTS.md still references removed currentAnnouncement.ts');
    }
  }

  return failures;
}

export function isGitSymlinkPlaceholder(entry, content) {
  return /^120000 [a-f0-9]+ 0\t[^\r\n]+$/.test(entry) && content === 'AGENTS.md';
}

export function readAgentDocRecords(root = REPOSITORY_ROOT) {
  return discoverAgentPaths(root).map((agentPath) => {
    const directory = dirname(join(root, agentPath));
    const claudePath = join(directory, 'CLAUDE.md');
    let claudeKind = 'missing';
    let claudeTarget = null;
    try {
      const stat = lstatSync(claudePath);
      claudeKind = stat.isSymbolicLink() ? 'symlink' : 'file';
      if (stat.isSymbolicLink()) claudeTarget = readlinkSync(claudePath);
      else if (process.platform === 'win32') {
        // Git materializes symlinks as exact target text when Windows lacks
        // symlink privileges. Verify the index mode as well as working bytes;
        // copied instruction documents must still fail closed.
        const gitPath = relative(root, claudePath).replaceAll('\\', '/');
        const entry = execFileSync('git', ['ls-files', '--stage', '--', gitPath], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
        if (isGitSymlinkPlaceholder(entry, readFileSync(claudePath, 'utf8'))) {
          claudeKind = 'symlink'; claudeTarget = 'AGENTS.md';
        }
      }
    } catch {
      // A missing compatibility document is reported by the validator.
    }
    return {
      agentPath,
      claudeKind,
      claudeTarget,
      content: readFileSync(join(root, agentPath), 'utf8'),
      topics: readRuleTopics(directory),
    };
  });
}

export function runAgentDocCheck(root = REPOSITORY_ROOT) {
  const records = readAgentDocRecords(root);
  const failures = validateAgentDocRecords(records);
  return { records, failures };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const { records, failures } = runAgentDocCheck();
    if (failures.length) {
      console.error('[check-agent-docs] failed');
      for (const failure of failures) console.error(`- ${failure}`);
      process.exit(1);
    }
    const topics = records.reduce((total, record) => total + record.topics.length, 0);
    console.log(`agent-doc check passed; verified ${records.length} AGENTS/CLAUDE pairs and ${topics} rule topics.`);
  } catch (error) {
    console.error('[check-agent-docs] failed');
    console.error(`- ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
