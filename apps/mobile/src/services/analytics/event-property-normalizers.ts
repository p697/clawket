import type { AnalyticsEventName } from './events';

const ANALYTICS_MODEL_PROVIDERS = new Set([
  'anthropic',
  'azure',
  'azure-openai',
  'bedrock',
  'cerebras',
  'cohere',
  'deepseek',
  'fireworks',
  'gemini',
  'google',
  'google-gemini',
  'groq',
  'hermes',
  'lmstudio',
  'mistral',
  'ollama',
  'openai',
  'openai-codex',
  'openclaw',
  'openrouter',
  'perplexity',
  'together',
  'venice',
  'xai',
]);

const CONNECTION_ERROR_CODES = new Set([
  'unknown',
  'aborted',
  'bad_token',
  'bootstrap_handoff_failed',
  'bridge_offline',
  'challenge_failed',
  'challenge_timeout',
  'config_missing',
  'connection_failed',
  'connection_restarted',
  'first_frame_timeout',
  'first_health_timeout',
  'frame_too_large',
  'gateway_offline',
  'heartbeat_timeout',
  'invalid_connect_challenge',
  'invalid_frame',
  'invalid_json',
  'invalid_request',
  'network',
  'not_connected',
  'pairing_expired',
  'pairing_required',
  'pairing_invalid_backend',
  'pairing_backend_mismatch',
  'pairing_preview_requires_debug_mode',
  'pairing_official_environment_mismatch',
  'pairing_saved_connection_mismatch',
  'rate_limited',
  'request_timeout',
  'server',
  'timeout',
  'unauthorized',
  'unsupported',
  'ws_connect_timeout',
  'ws_error',
  'ws_open_failed',
]);

const VOICE_ERROR_CODES = new Set([
  'ERR_MICROPHONE_PERMISSION_DENIED',
  'ERR_SPEECH_PERMISSION_DENIED',
  'ERR_SPEECH_START_FAILED',
  'ERR_SPEECH_UNAVAILABLE',
]);

// Native capture reports audio port categories only, never device names.
const VOICE_INPUT_ROUTES = new Set(['built_in', 'bluetooth', 'wired', 'usb', 'car', 'none', 'other']);

const SETTINGS_ROWS = new Set([
  'channels_devices',
  'channels_devices_channels',
  'channels_devices_devices',
  'channels_devices_nodes',
  'connection',
  'connection_bridge_capabilities',
  'connection_bridge_version',
  'connection_environment',
  'connection_last_ready',
  'connection_reconnect',
  'connection_remove',
  'connection_status',
  'cron',
  'cron_create',
  'cron_heartbeat',
  'cron_tasks',
  'files',
  'files_browse',
  'files_edit',
  'identity',
  'identity_profile',
  'logs',
  'logs_view',
  'models',
  'models_default',
  'models_providers_cost',
  'models_thinking',
  'openclaw',
  'openclaw_backups',
  'openclaw_config',
  'openclaw_diagnostics',
  'openclaw_permissions',
  'providers',
  'skills',
  'skills_discover',
  'skills_installed',
  'tools',
  'tools_catalog',
  'usage',
  'usage_activity',
  'usage_cost',
]);

/** OpenClaw bundled channel ids; plugin channels report as `other`. */
const CHANNEL_PLATFORMS = new Set([
  'discord',
  'feishu',
  'googlechat',
  'imessage',
  'irc',
  'line',
  'matrix',
  'mattermost',
  'msteams',
  'nextcloud-talk',
  'nostr',
  'signal',
  'slack',
  'sms',
  'synology-chat',
  'telegram',
  'twitch',
  'whatsapp',
  'zalo',
  'zalouser',
]);

const DM_SCOPE_VALUES = new Set([
  'main',
  'per-peer',
  'per-channel-peer',
  'per-account-channel-peer',
]);

const PAYWALL_FAILURE_REASONS = new Set([
  'cancelled',
  'pending',
  'offerings_unavailable',
]);

const STORE_ERROR_CODES = new Set([
  'BILLING_UNAVAILABLE',
  'CONFIGURATION_ERROR',
  'ENTITLEMENT_INACTIVE',
  'ITEM_UNAVAILABLE',
  'NETWORK_ERROR',
  'PAYMENT_PENDING_ERROR',
  'PRODUCT_ALREADY_PURCHASED_ERROR',
  'PRODUCT_NOT_AVAILABLE_FOR_PURCHASE_ERROR',
  'PURCHASE_CANCELLED_ERROR',
  'PURCHASE_NOT_ALLOWED_ERROR',
  'RESTORE_NOT_FOUND',
  'STORE_PROBLEM_ERROR',
  'UNKNOWN',
]);

function normalizeAnalyticsToken(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function normalizeAnalyticsModelProvider(value: string): string {
  const provider = value.trim().toLowerCase();
  if (provider === 'custom' || provider.startsWith('custom:')) return 'custom';
  return ANALYTICS_MODEL_PROVIDERS.has(provider) ? provider : 'other';
}

function normalizeAnalyticsCode(event: AnalyticsEventName, value: string): string {
  if (event === 'chat_voice_input_failed') {
    const code = value.trim().toUpperCase();
    return VOICE_ERROR_CODES.has(code) ? code : 'other';
  }
  const code = normalizeAnalyticsToken(value);
  return CONNECTION_ERROR_CODES.has(code) ? code : 'other';
}

/** Release versions are bounded by the catalog; anything else is `other`. */
function normalizeAppVersion(value: string): string {
  const version = value.trim();
  return /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version) ? version : 'other';
}

function normalizeSettingsRow(value: string): string {
  const row = normalizeAnalyticsToken(value);
  return SETTINGS_ROWS.has(row) ? row : 'other';
}

function normalizePaywallFailureReason(value: string): string {
  const reason = value.trim();
  if (PAYWALL_FAILURE_REASONS.has(reason)) return reason;
  if (!reason.startsWith('store_error:')) return 'other';
  const code = reason.slice('store_error:'.length).trim().toUpperCase();
  return `store_error:${STORE_ERROR_CODES.has(code) ? code : 'OTHER'}`;
}

export function normalizeAnalyticsEventString(
  event: AnalyticsEventName,
  property: string,
  value: string,
): string {
  if (event === 'gateway_scan_step' && property === 'step') {
    return ['camera', 'denied', 'cancel', 'invalid', 'parsed', 'photo', 'error'].includes(value) ? value : 'other';
  }
  if (event === 'gateway_scan_qr_tapped' && property === 'entry') {
    return value === 'any' || value === 'backend' ? value : 'other';
  }
  if (event === 'onboarding_doorway_chosen' || event === 'onboarding_shared'
    || ((event === 'pairing_code_submitted' || event === 'gateway_scan_qr_tapped') && property === 'backend')) {
    const values: Record<string, readonly string[]> = {
      choice: ['openclaw', 'hermes', 'others', 'code', 'no_assistant'],
      what: ['message', 'command', 'install'],
      backend: ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness', 'unconfigured'],
    };
    return values[property]?.includes(value) ? value : 'other';
  }
  if (event === 'app_review_request') {
    const values: Record<string, readonly string[]> = {
      outcome: ['requested', 'skipped', 'unavailable', 'error'],
      reason: ['eligible', 'experience', 'stale', 'cooldown', 'annual_limit', 'version', 'native', 'operation'],
    };
    return values[property]?.includes(value) ? value : 'other';
  }
  if (event === 'reconnect') {
    const values: Record<string, readonly string[]> = {
      backend: ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness'],
      transport: ['local', 'relay', 'tailscale', 'cloudflare', 'custom'],
      reason: ['tick_timeout', 'socket_close', 'probe_failed', 'seq_gap', 'foreground'],
      origin: ['foreground', 'health_probe', 'transport', 'adapter'],
      cause: ['unknown', 'socket_close', 'heartbeat_timeout', 'socket_open_timeout', 'handshake_timeout', 'health_failed', 'not_ready', 'seq_gap'],
    };
    return values[property]?.includes(value) ? value : 'other';
  }
  if (event === 'transport_diagnostic' && property !== 'code') {
    const values: Record<string, readonly string[]> = {
      backend: ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness'],
      transport: ['local', 'relay', 'tailscale', 'cloudflare', 'custom'],
      environment: ['production', 'preview', 'custom', 'unknown'],
      event: ['error', 'close'],
      phase: ['idle', 'connecting', 'handshaking', 'ready', 'reconnecting', 'closed'],
    };
    return values[property]?.includes(value) ? value : 'other';
  }
  if (event === 'connection_diagnostic' && property !== 'code') {
    const values: Record<string, readonly string[]> = {
      backend: ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness', 'unknown'],
      transport: ['local', 'relay', 'tailscale', 'cloudflare', 'custom'],
      operation: ['connect', 'foreground_recovery', 'pair_claim', 'pair_claim_code', 'pair_validation'],
      environment: ['production', 'preview', 'custom', 'unknown'],
      detected_backend: ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness', 'unknown'],
      detected_environment: ['production', 'preview', 'custom', 'unknown'],
      outcome: ['success', 'error', 'timeout'],
      phase: ['socket', 'handshake', 'ready', 'fetch', 'body', 'pair_payload', 'pair_claim_result', 'pair_saved_connection'],
      network: ['offline', 'wifi', 'cellular', 'ethernet', 'other', 'unknown', 'not_sampled'],
      evidence: ['http_response', 'os_offline', 'unconfirmed', 'completed', 'local_validation'],
    };
    if (values[property]) return values[property].includes(value) ? value : 'other';
    // Numeric diagnostic fields must never become a free-text escape hatch.
    if (['http_status', 'elapsed_ms'].includes(property)) return 'other';
  }
  if (event.startsWith('paywall_') && property === 'entry') {
    return ['feature', 'pro_badge', 'grace_banner', 'membership_card', 'announcement', 'deep_link'].includes(value) ? value : 'other';
  }
  if (event === 'pro_gate_viewed') {
    return ['logs', 'usage', 'configManage', 'openclawPermissions', 'openclawDiagnostics'].includes(value) ? value : 'other';
  }
  if (event === 'gateway_secure_pairing_finished') {
    const values: Record<string, readonly string[]> = {
      method: ['link', 'code'],
      environment: ['production', 'preview'],
      reason: ['connected', 'declined', 'network', 'invalid_code', 'rate_limited', 'expired', 'handshake', 'invalid_invitation', 'claim_failed', 'unknown'],
    };
    return values[property]?.includes(value) ? value : 'other';
  }
  if (event === 'onboarding_pairing_failed') {
    const values: Record<string, readonly string[]> = {
      backend: ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness'],
      method: ['code', 'scan', 'link'],
      reason: ['not_found', 'expired', 'used', 'other_backend', 'unrecognized', 'no_code', 'broken_link', 'wrong_qr',
        'computer', 'network', 'busy', 'server', 'preview', 'environment', 'not_saved'],
    };
    return values[property]?.includes(value) ? value : 'other';
  }
  if (event === 'agent_file_activity') {
    const allowed: Record<string, readonly string[]> = {
      action: ['edit', 'saved', 'failed'],
      document: ['agents', 'soul', 'identity', 'user', 'bootstrap', 'memory'],
      backend: ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness'],
    };
    return allowed[property]?.includes(value) ? value : 'other';
  }
  if (property === 'provider') return normalizeAnalyticsModelProvider(value);
  if (property === 'code') return normalizeAnalyticsCode(event, value);
  if (event === 'channel_dm_scope_changed' && property === 'scope') {
    return DM_SCOPE_VALUES.has(value.trim()) ? value.trim() : 'other';
  }
  if (event === 'channel_account_toggled' && property === 'channel') {
    const channel = value.trim().toLowerCase();
    return CHANNEL_PLATFORMS.has(channel) ? channel : 'other';
  }
  if (event === 'settings_row_opened' && property === 'row') return normalizeSettingsRow(value);
  if (event === 'chat_voice_input_timing' && property === 'input_route') {
    return VOICE_INPUT_ROUTES.has(value) ? value : 'other';
  }
  if (event.startsWith('app_update_announcement_')) {
    if (property === 'version') return normalizeAppVersion(value);
    if (property === 'entry') return normalizeAnalyticsToken(value).slice(0, 48) || 'other';
  }
  if (
    (event === 'paywall_purchase_failed' || event === 'paywall_restore_failed')
    && property === 'reason'
  ) {
    return normalizePaywallFailureReason(value);
  }
  return value;
}
