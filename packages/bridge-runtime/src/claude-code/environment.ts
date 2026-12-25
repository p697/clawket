/**
 * Variables Claude Code sets by itself for the programs a session starts, and the SDK's own identity. None is
 * user configuration. Inherited, they present a process Clawket starts as part of the session, editor or app
 * that happened to start Clawket.
 */
const SESSION_MARKERS = [
  'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_AGENT_SDK_VERSION',
  'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_SESSION_KIND', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_SESSION_ACCESS_TOKEN', 'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_BRIDGE_SESSION_ID',
  'CLAUDE_CODE_REMOTE', 'CLAUDE_CODE_REMOTE_SESSION_ID', 'CLAUDE_BG_BACKEND',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_PID', 'CLAUDE_EFFORT', 'CLAUDE_JOB_DIR',
] as const;

/**
 * Variables that a session or its host (Claude Desktop, an editor) sets for that one session, but that a person
 * or another program may set too. They are dropped only when a surrounding session is evident.
 *
 * Provider, endpoint and credential variables are deliberately absent, including the host-managed ones: removing
 * part of them could send the user's own login to someone else's endpoint. Restrictions (CLAUDE_CODE_RESTRICTED,
 * CLAUDE_CODE_SAFE_MODE) stay as well; a restricted session must not gain rights through Clawket.
 */
const HOST_SETTINGS = [
  'AI_AGENT', 'TRACEPARENT', 'TRACESTATE', 'CLAUDE_ENV_FILE',
  'CLAUDE_CODE_ACCOUNT_UUID', 'CLAUDE_CODE_ORGANIZATION_UUID', 'CLAUDE_CODE_USER_EMAIL', 'CLAUDE_CODE_DESKTOP_APP_VERSION',
  // These promise the process a host that refreshes its sign-in; Clawket is not that host.
  'CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH', 'CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH', 'CLAUDE_CODE_SDK_HAS_SESSIONS_OAUTH_REFRESH',
  'CLAUDE_CODE_HOST_WORKTREE', 'CLAUDE_CODE_HOST_WORKTREE_FENCE', 'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_HOST_SHORT_SCRATCHPAD', 'CLAUDE_CODE_HOST_SHORT_TEMP_DIRS',
  'CLAUDE_CODE_SIMPLE', 'CLAUDE_CODE_DISABLE_CRON', 'CLAUDE_CODE_DISABLE_TERMINAL_TITLE', 'CLAUDE_CODE_EAGER_FLUSH',
  'CLAUDE_CODE_EMIT_STARTUP_TIMING', 'CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES', 'CLAUDE_CODE_ENABLE_ASK_USER_QUESTION_TOOL',
  'CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING', 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS', 'CLAUDE_CODE_REPORT_FINDINGS',
  'CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS', 'CLAUDE_CODE_STARTUP_FAILURE_RESULTS', 'CLAUDE_CODE_TERMINAL_MCP_TOOLS',
  'CLAUDE_PREVIEW_CLASSIFIER_FLOOR', 'CLAUDE_AGENT_SDK_MCP_NO_PREFIX',
  'MCP_CONNECTION_NONBLOCKING', 'MCP_SERVER_CONNECTION_BATCH_SIZE',
] as const;

/**
 * The one environment for every Claude Code process Clawket starts: the user's own configuration (config folder,
 * provider, API key or base URL, proxy, telemetry choice) without the markers of a session around Clawket, and
 * with Clawket named as the client. The entry point is left to Claude Code and its SDK, which state their own.
 */
export function claudeEnvironment(clientVersion?: string, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  // Windows keeps the case a variable was set with and ignores it on lookup.
  const present = new Set(Object.keys(source).map(name => name.toUpperCase()));
  const surrounded = present.has('CLAUDECODE') || present.has('CLAUDE_CODE_ENTRYPOINT');
  const dropped = new Set<string>([...SESSION_MARKERS, ...(surrounded ? HOST_SETTINGS : []), 'CLAUDE_AGENT_SDK_CLIENT_APP']);
  const kept = Object.entries(source).filter(([name]) => !dropped.has(name.toUpperCase()));
  return { ...Object.fromEntries(kept), CLAUDE_AGENT_SDK_CLIENT_APP: clientVersion ? `clawket/${clientVersion}` : 'clawket' };
}
