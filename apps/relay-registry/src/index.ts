import { canonicalizeOfficialRelayUrl, resolveOfficialRelayService } from '../../../packages/bridge-core/src/official-relay';
import {
  errorResponse,
  hmacSha256Hex,
  isSecurePairingSecretConfigured,
  issuePairingRelayTicket,
  jsonResponse,
  normalizeRegion,
  parsePositiveInt,
  readBearerToken,
  sha256Hex,
  SECURE_PAIRING_V2_CAPABILITY,
  type PairAccessCodeRequest,
  type PairAccessCodeResponse,
  type PairClaimRequest,
  type PairingFailure,
  type PairClaimResponse,
  type PairRegisterRequest,
  type PairRegisterResponse,
  type PairingSessionCiphertext,
  type PairingSessionCreateRequest,
  type PairingSessionCreateResponse,
  type PairingSessionReadResponse,
  type PairingSessionResolveRequest,
  type SecurePairingResolveRequest,
  type SecurePairingResolveResponse,
  type HermesPairAccessCodeRequest,
  type HermesPairAccessCodeResponse,
  type HermesPairCodeClaimRequest,
  type HermesPairClaimRequest,
  type HermesPairClaimResponse,
  type HermesPairRegisterRequest,
  type HermesPairRegisterResponse,
  type HermesPairingSessionCreateRequest,
} from '@clawket/shared';
import {
  OPENCLAW_REGISTRY_POLICY,
  resolveRegistryBackendPolicy,
  type RegistryBackendPolicy,
} from './backend-policy';
import {
  consumeAttempt, endCodes, expirationTtlSeconds, explainUnknownCode, indexCode, readCodeFate, rememberCodes,
  type CodeIndexEnv,
} from './code-fate';
import { landingLanguage, renderEndedPage, renderInvitationPage } from './landing-page';
import { countPairing } from './pair-counts';
import { PairRegisterRateLimiter } from './pair-register-rate-limiter';

export { PairRegisterRateLimiter } from './pair-register-rate-limiter';

interface Env extends CodeIndexEnv {
  RELAY_BACKEND?: string;
  ROUTES_KV?: KVNamespace;
  HERMES_ROUTES_KV?: KVNamespace;
  RELAY_REGION_MAP: string;
  PAIR_ACCESS_CODE_TTL_SEC?: string;
  PAIR_CLIENT_TOKEN_MAX?: string;
  PAIR_PUBLIC_BASE_URL?: string;
  PAIR_SESSION_RESOLVE_MAX_ATTEMPTS?: string;
  PAIRING_TICKET_SECRET?: string;
  APPLE_APP_IDS?: string;
  ANDROID_APP_LINK_PACKAGE?: string;
  ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS?: string;
  PAIRING_SYNC_SECRET?: string;
  RELAY_SYNC_SERVICE?: Fetcher;
  PAIR_REGISTER_LIMITER: DurableObjectNamespace<PairRegisterRateLimiter>;
  PAIR_COUNTS?: AnalyticsEngineDataset;
}

type PairClientTokenRecord = {
  hash: string;
  label: string | null;
  createdAt: string;
  lastUsedAt: string | null;
};

type PairGatewayRecord = {
  gatewayId: string;
  relayUrl: string;
  region: string;
  displayName: string | null;
  relaySecretHash: string;
  accessCodeHash: string | null;
  accessCodeExpiresAt: string | null;
  pairingSessionId: string | null;
  pairingSessionCodeHash: string | null;
  pairingSessionShortCodeLookup: string | null;
  clientTokens: PairClientTokenRecord[];
  createdAt: string;
  updatedAt: string;
};

type PairBridgeRecord = {
  bridgeId: string;
  relayUrl: string;
  region: string;
  displayName: string | null;
  relaySecretHash: string;
  accessCodeHash: string | null;
  accessCodeExpiresAt: string | null;
  /** Written only once this Bridge asks for a link; records without one keep their earlier shape. */
  pairingSessionId?: string | null;
  clientTokens: PairClientTokenRecord[];
  createdAt: string;
  updatedAt: string;
};

type PairPrincipalRecord = PairGatewayRecord | PairBridgeRecord;

type PairPrincipalLookupResult =
  | { ok: true; record: PairPrincipalRecord | null }
  | { ok: false; principalId: string };

/** Long enough for an assistant to answer and a person to install the App; six digits stay guess-limited per source. */
const ACCESS_CODE_TTL_FALLBACK_SEC = 20 * 60;
const PAIR_CLIENT_TOKEN_MAX_FALLBACK = 8;
const ACCESS_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const ACCESS_CODE_LENGTH = 6;
const ACCESS_CODE_RANDOM_LIMIT = Math.floor(256 / ACCESS_CODE_ALPHABET.length) * ACCESS_CODE_ALPHABET.length;
const PAIR_SESSION_RESOLVE_MAX_ATTEMPTS_FALLBACK = 5;
const PAIR_SESSION_MAX_CIPHERTEXT_LENGTH = 64 * 1024;
const UNCLAIMED_PAIR_RECORD_TTL_SEC = 24 * 60 * 60;
const CLAIMED_PAIR_RECORD_TTL_SEC = 365 * 24 * 60 * 60;

type PairingSessionRecord = {
  sessionId: string;
  gatewayId: string;
  displayName: string | null;
  expiresAt: string;
  linkPayload: PairingSessionCiphertext;
  /** Absent for Hermes, whose six-character code is claimed directly. */
  codePayload?: PairingSessionCiphertext;
  codeHash?: string;
  shortCodeLookup: string | null;
};

export default {
  async fetch(request, env): Promise<Response> {
    const startedAt = Date.now();
    if (request.method === 'OPTIONS') return handleCors();

    const policy = resolveRegistryBackendPolicy(env.RELAY_BACKEND);
    const url = new URL(request.url);
    let response: Response;

    if (request.method === 'GET' && url.pathname === '/v1/health') {
      response = withCors(jsonResponse({ ok: true, regions: Object.keys(readRelayMap(env)) }));
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (request.method === 'GET'
      && url.pathname === '/.well-known/apple-app-site-association') {
      response = appleAppSiteAssociationResponse(env);
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (request.method === 'GET'
      && url.pathname === '/.well-known/assetlinks.json') {
      response = androidAssetLinksResponse(env);
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (request.method === 'POST' && url.pathname === `${policy.pairBasePath}/register`) {
      response = withCors(await handlePairRegister(request, env, policy));
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (request.method === 'POST' && url.pathname === `${policy.pairBasePath}/access-code`) {
      response = withCors(await handlePairAccessCode(request, env, policy));
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (request.method === 'POST' && url.pathname === `${policy.pairBasePath}/claim`) {
      response = withCors(await handlePairClaim(request, env, policy));
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (policy.backend === 'hermes'
      && request.method === 'POST'
      && url.pathname === '/v1/hermes/pair/claim-code') {
      response = withCors(await handleHermesPairCodeClaim(request, env, policy));
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (request.method === 'POST' && url.pathname === '/v1/pair/session') {
      response = withCors(await handlePairingSessionCreate(request, env, policy));
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (policy.wireProtocol === 'gateway'
      && request.method === 'POST'
      && url.pathname === '/v1/pair/session/resolve') {
      response = withCors(await handlePairingSessionResolve(request, env, policy));
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (policy.wireProtocol === 'gateway'
      && request.method === 'POST'
      && url.pathname === '/v2/pair/session/resolve') {
      response = withCors(await handleSecurePairingSessionResolve(request, env, policy));
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (request.method === 'GET' && url.pathname.startsWith('/v1/pair/session/')) {
      const sessionId = decodeURIComponent(url.pathname.slice('/v1/pair/session/'.length));
      response = withCors(await handlePairingSessionRead(env, policy, sessionId, 'link'));
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (request.method === 'GET' && url.pathname.startsWith('/pair/')) {
      const sessionId = decodeURIComponent(url.pathname.slice('/pair/'.length));
      response = await handlePairingLandingPage(request, env, policy, sessionId, url.origin);
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    if (request.method === 'GET' && url.pathname.startsWith(policy.verifyPathPrefix)) {
      const principalId = decodeURIComponent(url.pathname.slice(policy.verifyPathPrefix.length));
      response = withCors(await handleVerify(request, env, policy, principalId));
      logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
      return response;
    }

    response = withCors(errorResponse('NOT_FOUND', 'Route not found', 404));
    logRegistryTelemetry(policy, 'http_request', request, url, response.status, Date.now() - startedAt);
    return response;
  },
} satisfies ExportedHandler<Env>;

async function handlePairRegister(
  request: Request,
  env: Env,
  policy: RegistryBackendPolicy,
): Promise<Response> {
  if (await consumePairRegisterAttempt(request, env)) {
    return errorResponse(
      'PAIRING_REGISTER_RATE_LIMITED',
      'Too many pairing registration attempts. Try again later.',
      429,
    );
  }
  const body = await readJson<PairRegisterRequest | HermesPairRegisterRequest>(request);
  const relayMap = readRelayMap(env);
  const region = resolveRegion(request, body?.preferredRegion ?? undefined);
  const relayUrl = resolveRelayUrl(relayMap, region);
  if (!relayUrl) {
    return errorResponse('RELAY_REGION_UNAVAILABLE', `No relay URL configured for region ${region}`, 500);
  }

  const now = new Date().toISOString();
  const principalId = `${policy.principalIdPrefix}${crypto.randomUUID().replace(/-/g, '')}`;
  const relaySecret = generateRelaySecret(policy);
  const accessCode = generateAccessCode();
  const accessCodeHash = await sha256Hex(accessCode);
  const accessCodeExpiresAt = new Date(
    Date.now() + parsePositiveInt(env.PAIR_ACCESS_CODE_TTL_SEC, ACCESS_CODE_TTL_FALLBACK_SEC) * 1000,
  ).toISOString();

  const record = createPairRecord(policy, {
    principalId,
    relayUrl,
    region,
    displayName: body?.displayName?.trim() || null,
    relaySecretHash: await sha256Hex(relaySecret),
    accessCodeHash,
    accessCodeExpiresAt,
    createdAt: now,
    updatedAt: now,
  });

  const kv = routesKv(env, policy);
  await putPairRecord(kv, policy, record);
  if (policy.backend === 'hermes') {
    await Promise.all([
      putDirectAccessCodeLookup(kv, accessCodeHash, principalId, accessCodeExpiresAt),
      indexCode(env, policy.backend, accessCodeHash, accessCodeExpiresAt),
    ]);
  }
  await rememberCodes(kv, [accessCodeHash], accessCodeExpiresAt);
  countPairing(env.PAIR_COUNTS, policy.backend, 'created');

  const response = {
    [policy.principalParam]: principalId,
    relaySecret,
    relayUrl,
    accessCode,
    accessCodeExpiresAt,
    displayName: record.displayName,
    region,
  } as unknown as PairRegisterResponse | HermesPairRegisterResponse;
  return jsonResponse(response, 200);
}

async function handlePairAccessCode(
  request: Request,
  env: Env,
  policy: RegistryBackendPolicy,
): Promise<Response> {
  const body = await readJson<PairAccessCodeRequest | HermesPairAccessCodeRequest>(request);
  const principalId = requestPrincipalId(body, policy)?.trim();
  if (!principalId) {
    return errorResponse(policy.errors.invalidPrincipal, `${policy.principalParam} is required`, 400);
  }
  if (!body?.relaySecret?.trim()) return errorResponse('INVALID_RELAY_SECRET', 'relaySecret is required', 400);

  const kv = routesKv(env, policy);
  const lookup = await getPairRecord(kv, policy, principalId);
  if (!lookup.ok) return pairingRecordCorruptResponse(policy, lookup.principalId);
  const record = lookup.record;
  if (!record) return errorResponse(policy.errors.principalNotFound, `${policy.principalLabel} not found`, 404);
  if (await sha256Hex(body.relaySecret.trim()) !== record.relaySecretHash) {
    return errorResponse('UNAUTHORIZED', 'Invalid relay secret', 401);
  }

  const accessCode = generateAccessCode();
  const nextDisplayName = body.displayName === undefined
    ? record.displayName
    : body.displayName?.trim() || null;
  const nextAccessCodeHash = await sha256Hex(accessCode);
  const nextAccessCodeExpiresAt = new Date(
    Date.now() + parsePositiveInt(env.PAIR_ACCESS_CODE_TTL_SEC, ACCESS_CODE_TTL_FALLBACK_SEC) * 1000,
  ).toISOString();
  const previousAccessCodeHash = record.accessCodeHash;
  const previousWasLive = previousAccessCodeHash !== null
    && Date.parse(record.accessCodeExpiresAt ?? '') > Date.now();
  const next: PairPrincipalRecord = {
    ...withoutPairingSession(record),
    displayName: nextDisplayName,
    accessCodeHash: nextAccessCodeHash,
    accessCodeExpiresAt: nextAccessCodeExpiresAt,
    updatedAt: new Date().toISOString(),
  };
  await deletePairingSession(kv, record);
  await putPairRecord(kv, policy, next);
  if (policy.backend === 'hermes') {
    await Promise.all([
      putDirectAccessCodeLookup(kv, nextAccessCodeHash, principalId, nextAccessCodeExpiresAt),
      indexCode(env, policy.backend, nextAccessCodeHash, nextAccessCodeExpiresAt),
      ...(previousAccessCodeHash && previousAccessCodeHash !== nextAccessCodeHash
        ? [kv.delete(directAccessCodeLookupKey(previousAccessCodeHash))]
        : []),
    ]);
  }
  await Promise.all([
    endCodes(kv, invitationLookups(record), 'expired'),
    rememberCodes(kv, [nextAccessCodeHash], nextAccessCodeExpiresAt),
  ]);
  countPairing(env.PAIR_COUNTS, policy.backend, 'created');
  if (previousWasLive) countPairing(env.PAIR_COUNTS, policy.backend, 'replaced');

  const response = {
    [policy.principalParam]: principalId,
    relayUrl: next.relayUrl,
    accessCode,
    accessCodeExpiresAt: next.accessCodeExpiresAt as string,
    displayName: next.displayName,
    region: next.region,
  } as unknown as PairAccessCodeResponse | HermesPairAccessCodeResponse;
  return jsonResponse(response, 200);
}

async function handlePairClaim(
  request: Request,
  env: Env,
  policy: RegistryBackendPolicy,
): Promise<Response> {
  const body = await readJson<PairClaimRequest | HermesPairClaimRequest>(request);
  const principalId = requestPrincipalId(body, policy)?.trim();
  if (!principalId) {
    return errorResponse(policy.errors.invalidPrincipal, `${policy.principalParam} is required`, 400);
  }
  const normalizedAccessCode = normalizeAccessCode(body?.accessCode);
  if (!normalizedAccessCode) return errorResponse('INVALID_ACCESS_CODE', 'accessCode is required', 400);

  return claimPairAccessCode(
    env,
    policy,
    principalId,
    normalizedAccessCode,
    body?.clientLabel,
  );
}

async function handleHermesPairCodeClaim(
  request: Request,
  env: Env,
  policy: RegistryBackendPolicy,
): Promise<Response> {
  if (await consumePairingResolveAttempt(request, env, policy)) {
    return errorResponse('PAIRING_CODE_RATE_LIMITED', 'Too many pairing code attempts. Try again later.', 429);
  }
  const body = await readJson<HermesPairCodeClaimRequest>(request);
  const accessCode = normalizeAccessCode(body?.accessCode);
  if (!accessCode) return errorResponse('INVALID_ACCESS_CODE', 'accessCode is required', 400);
  const kv = routesKv(env, policy);
  const codeHash = await sha256Hex(accessCode);
  const principalId = await kv.get(directAccessCodeLookupKey(codeHash));
  if (!principalId) {
    return pairingFailed(env, policy, 'PAIRING_CODE_NOT_FOUND', 'Pairing code is invalid or expired', 404,
      await explainMissingCode(request, env, policy, codeHash, codeHash));
  }
  return claimPairAccessCode(env, policy, principalId, accessCode, body?.clientLabel);
}

async function claimPairAccessCode(
  env: Env,
  policy: RegistryBackendPolicy,
  principalId: string,
  normalizedAccessCode: string,
  clientLabel?: string | null,
): Promise<Response> {

  const kv = routesKv(env, policy);
  const lookup = await getPairRecord(kv, policy, principalId);
  if (!lookup.ok) return pairingRecordCorruptResponse(policy, lookup.principalId);
  const record = lookup.record;
  const codeHash = await sha256Hex(normalizedAccessCode);
  const fate = async () => {
    const reason = await readCodeFate(kv, codeHash);
    return reason ? { reason } : undefined;
  };
  if (!record) {
    return pairingFailed(env, policy, policy.errors.principalNotFound, `${policy.principalLabel} not found`, 404, await fate());
  }

  if (!record.accessCodeHash || !record.accessCodeExpiresAt) {
    // Only a claim leaves a record without a code.
    return pairingFailed(env, policy, 'ACCESS_CODE_REQUIRED', `${policy.principalLabel} does not have an active access code`, 409,
      await fate() ?? { reason: 'used' });
  }
  if (Date.parse(record.accessCodeExpiresAt) <= Date.now()) {
    return pairingFailed(env, policy, 'ACCESS_CODE_EXPIRED', 'Access code expired', 410, { reason: 'expired' });
  }
  if (codeHash !== record.accessCodeHash) {
    return pairingFailed(env, policy, 'UNAUTHORIZED', 'Invalid access code', 401, await fate() ?? { reason: 'not_found' });
  }

  const now = new Date().toISOString();
  const issued = await mintClientToken(policy, record, env, clientLabel, now);
  const next: PairPrincipalRecord = {
    ...withoutPairingSession(issued.record),
    accessCodeHash: null,
    accessCodeExpiresAt: null,
  };
  await deletePairingSession(kv, record);
  await putPairRecord(kv, policy, next);
  if (policy.backend === 'hermes') {
    await kv.delete(directAccessCodeLookupKey(codeHash));
  }
  await Promise.all([
    endCodes(kv, invitationLookups(record), 'used'),
    syncClientTokensToRelay(env, policy, next),
  ]);
  countPairing(env.PAIR_COUNTS, policy.backend, 'claimed');
  return jsonResponse(buildPairClaimResponse(policy, next, issued.clientToken), 200);
}

async function handlePairingSessionCreate(request: Request, env: Env, policy: RegistryBackendPolicy): Promise<Response> {
  const body = await readJson<Partial<PairingSessionCreateRequest & HermesPairingSessionCreateRequest>>(request);
  // Hermes codes are claimed directly, so its invitation is the link alone.
  const hasCodeSession = policy.wireProtocol === 'gateway';
  const principalId = body?.[policy.principalParam]?.trim() ?? '';
  const relaySecret = body?.relaySecret?.trim() ?? '';
  const codeHash = body?.codeHash?.trim().toLowerCase() ?? '';
  const shortCodeHash = body?.shortCodeHash?.trim().toLowerCase() ?? '';
  if (!principalId) return errorResponse(policy.errors.invalidPrincipal, `${policy.principalParam} is required`, 400);
  if (!relaySecret) return errorResponse('UNAUTHORIZED', 'relaySecret is required', 401);
  if (hasCodeSession && !isSha256Hex(codeHash)) return errorResponse('INVALID_PAIRING_CODE', 'codeHash is invalid', 400);
  if (hasCodeSession && shortCodeHash && !isSha256Hex(shortCodeHash)) {
    return errorResponse('INVALID_SHORT_PAIRING_CODE', 'shortCodeHash is invalid', 400);
  }
  const { linkPayload, codePayload } = body ?? {};
  if (!isValidSessionCiphertext(linkPayload) || (hasCodeSession && !isValidSessionCiphertext(codePayload))) {
    return errorResponse('INVALID_PAIRING_PAYLOAD', 'Encrypted pairing payload is invalid', 400);
  }

  const kv = routesKv(env, policy);
  const lookup = await getPairRecord(kv, policy, principalId);
  if (!lookup.ok) return pairingRecordCorruptResponse(policy, lookup.principalId);
  const principal = lookup.record;
  if (!principal) return errorResponse(policy.errors.principalNotFound, `${policy.principalLabel} not found`, 404);
  if (await sha256Hex(relaySecret) !== principal.relaySecretHash) {
    return errorResponse('UNAUTHORIZED', 'Invalid relay secret', 401);
  }
  if (!principal.accessCodeHash || !principal.accessCodeExpiresAt) {
    return errorResponse('ACCESS_CODE_REQUIRED', `${policy.principalLabel} does not have an active access code`, 409);
  }
  if (Date.parse(principal.accessCodeExpiresAt) <= Date.now()) {
    return errorResponse('ACCESS_CODE_EXPIRED', 'Access code expired', 410);
  }

  const securePairingEnabled = Boolean(
    hasCodeSession
    && shortCodeHash
    && isSecurePairingSecretConfigured(env.PAIRING_TICKET_SECRET)
    && await relaySupportsSecurePairing(env, principal.relayUrl),
  );
  const shortCodeLookup = securePairingEnabled
    ? await securePairingCodeLookup(env, shortCodeHash)
    : null;
  await deletePairingSession(kv, principal);
  const sessionId = generatePairingSessionId();
  const record: PairingSessionRecord = {
    sessionId,
    gatewayId: principalId,
    displayName: principal.displayName,
    expiresAt: principal.accessCodeExpiresAt,
    linkPayload,
    ...(hasCodeSession ? { codePayload, codeHash } : {}),
    shortCodeLookup,
  };
  const ttl = expirationTtlSeconds(record.expiresAt);
  const sessionFields = hasCodeSession
    ? { pairingSessionId: sessionId, pairingSessionCodeHash: codeHash, pairingSessionShortCodeLookup: shortCodeLookup }
    : { pairingSessionId: sessionId };
  const next = { ...principal, ...sessionFields, updatedAt: new Date().toISOString() } as PairPrincipalRecord;
  // The access code outlives a replaced link; only the link and typed codes change here.
  const linkLookups = (item: PairPrincipalRecord) => invitationLookups({ ...item, accessCodeHash: null });
  await endCodes(kv, linkLookups(principal), 'expired');
  await Promise.all([
    kv.put(pairingSessionKey(sessionId), JSON.stringify(record), { expirationTtl: ttl }),
    ...(hasCodeSession ? [kv.put(pairingSessionCodeKey(codeHash), sessionId, { expirationTtl: ttl })] : []),
    ...(shortCodeLookup
      ? [kv.put(pairingSessionShortCodeKey(shortCodeLookup), sessionId, { expirationTtl: ttl })]
      : []),
    // The code the computer shows: six digits, or the longer one when either side cannot do six.
    ...(hasCodeSession ? [indexCode(env, policy.backend, shortCodeLookup ? shortCodeHash : codeHash, record.expiresAt)] : []),
    putPairRecord(kv, policy, next),
    rememberCodes(kv, linkLookups(next), record.expiresAt),
  ]);

  const response: PairingSessionCreateResponse = {
    sessionId,
    pairingUrl: `${resolvePairingPublicBase(request, env)}/pair/${encodeURIComponent(sessionId)}`,
    expiresAt: record.expiresAt,
    displayName: record.displayName,
    capabilities: securePairingEnabled ? [SECURE_PAIRING_V2_CAPABILITY] : [],
  };
  return jsonResponse(response);
}

async function handlePairingSessionRead(
  env: Env,
  policy: RegistryBackendPolicy,
  sessionId: string,
  payloadKind: 'link' | 'code',
): Promise<Response> {
  const kv = routesKv(env, policy);
  const record = await readPairingSession(kv, policy, sessionId);
  const encryptedPayload = payloadKind === 'link' ? record?.linkPayload : record?.codePayload;
  if (!record || !encryptedPayload) {
    const reason = await readPairingSessionFate(kv, sessionId);
    return pairingFailed(env, policy, 'PAIRING_SESSION_NOT_FOUND', 'Pairing session not found or expired', 404,
      { reason: reason ?? 'not_found' });
  }
  const response: PairingSessionReadResponse = {
    sessionId: record.sessionId,
    expiresAt: record.expiresAt,
    displayName: record.displayName,
    encryptedPayload,
  };
  return jsonResponse(response);
}

async function handlePairingSessionResolve(request: Request, env: Env, policy: RegistryBackendPolicy): Promise<Response> {
  if (await consumePairingResolveAttempt(request, env, policy)) {
    return errorResponse('PAIRING_CODE_RATE_LIMITED', 'Too many pairing code attempts. Try again later.', 429);
  }
  const body = await readJson<PairingSessionResolveRequest>(request);
  const codeHash = body?.codeHash?.trim().toLowerCase() ?? '';
  if (!isSha256Hex(codeHash)) return errorResponse('INVALID_PAIRING_CODE', 'Pairing code is invalid', 400);
  const sessionId = await routesKv(env, policy).get(pairingSessionCodeKey(codeHash));
  if (!sessionId) {
    return pairingFailed(env, policy, 'PAIRING_SESSION_NOT_FOUND', 'Pairing code is invalid or expired', 404,
      await explainMissingCode(request, env, policy, codeHash, codeHash));
  }
  return handlePairingSessionRead(env, policy, sessionId, 'code');
}

async function handleSecurePairingSessionResolve(
  request: Request,
  env: Env,
  policy: RegistryBackendPolicy,
): Promise<Response> {
  const ticketSecret = env.PAIRING_TICKET_SECRET?.trim() ?? '';
  if (!isSecurePairingSecretConfigured(ticketSecret)) {
    return errorResponse('SECURE_PAIRING_UNAVAILABLE', 'Secure short-code pairing is unavailable', 503);
  }
  if (await consumePairingResolveAttempt(request, env, policy)) {
    return errorResponse('PAIRING_CODE_RATE_LIMITED', 'Too many pairing code attempts. Try again later.', 429);
  }
  const body = await readJson<SecurePairingResolveRequest>(request);
  const codeHash = body?.codeHash?.trim().toLowerCase() ?? '';
  if (!isSha256Hex(codeHash)) return errorResponse('INVALID_PAIRING_CODE', 'Pairing code is invalid', 400);
  const kv = routesKv(env, policy);
  const lookup = await securePairingCodeLookup(env, codeHash);
  const missing = async () => pairingFailed(env, policy,
    'PAIRING_SESSION_NOT_FOUND', 'Pairing code is invalid or expired', 404,
    await explainMissingCode(request, env, policy, lookup, codeHash));
  const sessionId = await kv.get(pairingSessionShortCodeKey(lookup));
  if (!sessionId) return missing();
  const record = await readPairingSession(kv, policy, sessionId);
  if (!record || record.shortCodeLookup !== lookup) return missing();
  const gatewayLookup = await getPairRecord(kv, policy, record.gatewayId);
  if (!gatewayLookup.ok) return pairingRecordCorruptResponse(policy, gatewayLookup.principalId);
  const gateway = gatewayLookup.record;
  if (!gateway || gateway.pairingSessionId !== record.sessionId) return missing();
  const ticketExpiresAt = Math.min(Date.parse(record.expiresAt), Date.now() + 90_000);
  const relayTicket = await issuePairingRelayTicket({
    version: 2,
    scope: 'pairing',
    gatewayId: record.gatewayId,
    sessionId: record.sessionId,
    tokenId: crypto.randomUUID(),
    expiresAt: ticketExpiresAt,
  }, ticketSecret);
  const response: SecurePairingResolveResponse = {
    protocol: 2,
    sessionId: record.sessionId,
    gatewayId: record.gatewayId,
    relayUrl: gateway.relayUrl,
    relayTicket,
    expiresAt: record.expiresAt,
    displayName: record.displayName,
  };
  return jsonResponse(response);
}

async function handlePairingLandingPage(
  request: Request,
  env: Env,
  policy: RegistryBackendPolicy,
  sessionId: string,
  requestOrigin: string,
): Promise<Response> {
  const kv = routesKv(env, policy);
  const language = landingLanguage(request.headers.get('accept-language'));
  const record = await readPairingSession(kv, policy, sessionId);
  if (!record) return htmlResponse(renderEndedPage(language, await readPairingSessionFate(kv, sessionId) ?? 'expired'), 404);
  return htmlResponse(renderInvitationPage(language, {
    backend: policy.backend,
    sessionId: record.sessionId,
    displayName: record.displayName,
    remainingMs: Date.parse(record.expiresAt) - Date.now(),
    serverUrl: requestOrigin,
  }));
}

/** The status, code and message stay what released clients already understand; only `reason` is new. */
function pairingFailed(
  env: Env,
  policy: RegistryBackendPolicy,
  code: string,
  message: string,
  status: number,
  failure?: PairingFailure,
): Response {
  countPairing(env.PAIR_COUNTS, policy.backend, 'failed', failure?.reason);
  return errorResponse(code, message, status, failure);
}

/** Runs only after the ordinary attempt limit; `lookup` is how this Registry stores the code. */
async function explainMissingCode(
  request: Request,
  env: Env,
  policy: RegistryBackendPolicy,
  lookup: string,
  codeHash: string,
): Promise<PairingFailure | undefined> {
  const reason = await readCodeFate(routesKv(env, policy), lookup);
  return reason ? { reason } : explainUnknownCode(env, policy.backend, codeHash, request, resolveMaxAttempts(env));
}

async function handleVerify(
  request: Request,
  env: Env,
  policy: RegistryBackendPolicy,
  principalId: string,
): Promise<Response> {
  if (!principalId.trim()) {
    return errorResponse(policy.errors.invalidPrincipal, `${policy.principalParam} is required`, 400);
  }
  const token = readBearerToken(request);
  if (!token) return errorResponse('UNAUTHORIZED', 'Missing token for verify', 401);

  const lookup = await getPairRecord(routesKv(env, policy), policy, principalId.trim());
  if (!lookup.ok) return pairingRecordCorruptResponse(policy, lookup.principalId);
  const record = lookup.record;
  if (!record) return errorResponse(policy.errors.principalNotFound, `${policy.principalLabel} not found`, 404);

  const tokenHash = await sha256Hex(token);
  if (tokenHash === record.relaySecretHash) {
    // Hermes has always used the gateway/client wire-role vocabulary even though
    // its semantic owner is a bridge. M2a must preserve that public response.
    return jsonResponse({ ok: true, role: 'gateway' }, 200);
  }
  if (record.clientTokens.some((item) => item.hash === tokenHash)) {
    return jsonResponse({ ok: true, role: 'client' }, 200);
  }
  return errorResponse('UNAUTHORIZED', 'Invalid pairing token', 401);
}

async function getPairRecord(
  kv: KVNamespace,
  policy: RegistryBackendPolicy,
  principalId: string,
): Promise<PairPrincipalLookupResult> {
  const raw = await kv.get(pairRecordKey(policy, principalId));
  if (!raw) return { ok: true, record: null };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed
      || typeof parsed[policy.principalParam] !== 'string'
      || typeof parsed.relaySecretHash !== 'string') {
      return { ok: false, principalId };
    }
    const clientTokens = Array.isArray(parsed.clientTokens) ? parsed.clientTokens : [];
    const common = {
      relayUrl: typeof parsed.relayUrl === 'string' ? canonicalizeOfficialRelayUrl(parsed.relayUrl, policy.backend) : '',
      region: typeof parsed.region === 'string' ? parsed.region : 'us',
      displayName: typeof parsed.displayName === 'string' ? parsed.displayName : null,
      relaySecretHash: parsed.relaySecretHash,
      accessCodeHash: typeof parsed.accessCodeHash === 'string' ? parsed.accessCodeHash : null,
      accessCodeExpiresAt: typeof parsed.accessCodeExpiresAt === 'string' ? parsed.accessCodeExpiresAt : null,
      // Tolerate legacy stored fields such as reusableCodes or issuedByReusableCodeId.
      clientTokens: clientTokens
        .filter((item): item is Record<string, unknown> => (
          typeof item === 'object' && item !== null && typeof item.hash === 'string'
        ))
        .map((item) => ({
          hash: item.hash as string,
          label: typeof item.label === 'string' ? item.label : null,
          createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
          lastUsedAt: typeof item.lastUsedAt === 'string' ? item.lastUsedAt : null,
        })),
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };

    if (policy.backend === 'hermes') {
      return {
        ok: true,
        record: {
          bridgeId: parsed.bridgeId as string,
          ...common,
          ...(typeof parsed.pairingSessionId === 'string' ? { pairingSessionId: parsed.pairingSessionId } : {}),
        },
      };
    }

    return {
      ok: true,
      record: {
        gatewayId: parsed.gatewayId as string,
        relayUrl: common.relayUrl,
        region: common.region,
        displayName: common.displayName,
        relaySecretHash: common.relaySecretHash,
        accessCodeHash: common.accessCodeHash,
        accessCodeExpiresAt: common.accessCodeExpiresAt,
        pairingSessionId: typeof parsed.pairingSessionId === 'string' ? parsed.pairingSessionId : null,
        pairingSessionCodeHash: typeof parsed.pairingSessionCodeHash === 'string' ? parsed.pairingSessionCodeHash : null,
        pairingSessionShortCodeLookup: typeof parsed.pairingSessionShortCodeLookup === 'string'
          ? parsed.pairingSessionShortCodeLookup
          : null,
        clientTokens: common.clientTokens,
        createdAt: common.createdAt,
        updatedAt: common.updatedAt,
      },
    };
  } catch {
    return { ok: false, principalId };
  }
}

async function putPairRecord(
  kv: KVNamespace,
  policy: RegistryBackendPolicy,
  record: PairPrincipalRecord,
): Promise<void> {
  await kv.put(pairRecordKey(policy, recordPrincipalId(record, policy)), JSON.stringify(record), {
    expirationTtl: record.clientTokens.length > 0
      ? CLAIMED_PAIR_RECORD_TTL_SEC
      : UNCLAIMED_PAIR_RECORD_TTL_SEC,
  });
}

async function syncClientTokensToRelay(
  env: Env,
  policy: RegistryBackendPolicy,
  record: PairPrincipalRecord,
): Promise<void> {
  const secret = env.PAIRING_SYNC_SECRET?.trim() ?? '';
  if (!secret) return;
  const endpoint = buildRelayPairingSyncUrl(record.relayUrl, policy);
  if (!endpoint) return;
  try {
    const requestInit: RequestInit = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-clawket-pairing-sync-secret': secret,
      },
      body: JSON.stringify({
        [policy.principalParam]: recordPrincipalId(record, policy),
        clientTokenHashes: record.clientTokens.map((item) => item.hash),
        updatedAt: Date.now(),
      }),
    };
    const response = policy.useRelaySyncServiceBinding && env.RELAY_SYNC_SERVICE
      ? await env.RELAY_SYNC_SERVICE.fetch(endpoint, requestInit)
      : await fetch(endpoint, requestInit);
    if (!response.ok) {
      console.warn(JSON.stringify({
        scope: policy.telemetryScope,
        event: 'relay_token_sync_failed',
        ts: new Date().toISOString(),
        status: response.status,
      }));
    }
  } catch {
    console.warn(JSON.stringify({
      scope: policy.telemetryScope,
      event: 'relay_token_sync_failed',
      ts: new Date().toISOString(),
      reason: 'transport_error',
    }));
  }
}

function buildRelayPairingSyncUrl(relayUrl: string, policy: RegistryBackendPolicy): string | null {
  const trimmed = relayUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    parsed.pathname = policy.relaySyncPath;
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

function resolveRegion(request: Request, preferred?: string): string {
  if (preferred?.trim()) return normalizeRegion(preferred);
  const country = (request as Request & { cf?: { country?: string } }).cf?.country ?? 'US';
  if (country === 'CN') return 'cn';
  if (['SG', 'MY', 'TH', 'VN', 'ID', 'PH', 'JP', 'KR', 'TW', 'HK', 'MO', 'IN', 'AU', 'NZ'].includes(country)) return 'sg';
  if (['GB', 'DE', 'FR', 'IT', 'ES', 'NL', 'SE', 'NO', 'DK', 'FI', 'PL', 'CZ', 'AT', 'CH', 'BE', 'IE', 'PT'].includes(country)) return 'eu';
  return 'us';
}

function resolveRelayUrl(map: Record<string, string>, region: string): string | null {
  return map[region] ?? map.us ?? null;
}

function readRelayMap(env: Env): Record<string, string> {
  const defaults: Record<string, string> = {
    cn: 'wss://relay-cn.clawket.ai/ws',
    sg: 'wss://relay-sg.clawket.ai/ws',
    us: 'wss://relay-us.clawket.ai/ws',
    eu: 'wss://relay-eu.clawket.ai/ws',
  };
  const raw = env.RELAY_REGION_MAP;
  if (!raw?.trim()) return defaults;
  const parsed = safeParseJson<Record<string, string>>(raw, {});
  return {
    ...defaults,
    ...Object.fromEntries(
      Object.entries(parsed)
        .filter(([, value]) => typeof value === 'string' && value.trim().startsWith('ws'))
        .map(([key, value]) => [key.trim().toLowerCase(), value.trim()]),
    ),
  };
}

function normalizeRequestPath(policy: RegistryBackendPolicy, pathname: string): string {
  if (pathname.startsWith(policy.verifyPathPrefix)) {
    return `${policy.verifyPathPrefix}:${policy.principalParam}`;
  }
  if (pathname === '/v1/pair/session/resolve') return pathname;
  if (pathname.startsWith('/v1/pair/session/')) return '/v1/pair/session/:sessionId';
  if (pathname.startsWith('/pair/')) return '/pair/:sessionId';
  const staticPaths = [
    '/v1/health', `${policy.pairBasePath}/register`, `${policy.pairBasePath}/access-code`,
    `${policy.pairBasePath}/claim`, '/v1/hermes/pair/claim-code', '/v1/pair/session',
    '/v2/pair/session/resolve', '/.well-known/apple-app-site-association', '/.well-known/assetlinks.json',
  ];
  return staticPaths.includes(pathname) ? pathname : '/:unmatched';
}

function logRegistryTelemetry(
  policy: RegistryBackendPolicy,
  event: string,
  request: Request,
  url: URL,
  status: number,
  elapsedMs: number,
): void {
  console.log(JSON.stringify({
    scope: policy.telemetryScope,
    event,
    ts: new Date().toISOString(),
    backend: policy.backend,
    method: ['GET', 'POST', 'OPTIONS', 'HEAD', 'PUT', 'PATCH', 'DELETE'].includes(request.method) ? request.method : 'OTHER',
    path: normalizeRequestPath(policy, url.pathname),
    status,
    elapsedMs,
  }));
}

async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function routesKv(env: Env, policy: RegistryBackendPolicy): KVNamespace {
  const binding = env[policy.kvBinding];
  if (!binding) throw new Error(`Missing Registry KV binding: ${policy.kvBinding}`);
  return binding;
}

function requestPrincipalId(
  body: PairAccessCodeRequest | HermesPairAccessCodeRequest | PairClaimRequest | HermesPairClaimRequest | null,
  policy: RegistryBackendPolicy,
): string | undefined {
  return (body as unknown as Record<string, string | undefined> | null)?.[policy.principalParam];
}

function recordPrincipalId(record: PairPrincipalRecord, policy: RegistryBackendPolicy): string {
  return (record as unknown as Record<string, string>)[policy.principalParam];
}

function createPairRecord(
  policy: RegistryBackendPolicy,
  input: {
    principalId: string;
    relayUrl: string;
    region: string;
    displayName: string | null;
    relaySecretHash: string;
    accessCodeHash: string;
    accessCodeExpiresAt: string;
    createdAt: string;
    updatedAt: string;
  },
): PairPrincipalRecord {
  if (policy.backend === 'hermes') {
    return {
      bridgeId: input.principalId,
      relayUrl: input.relayUrl,
      region: input.region,
      displayName: input.displayName,
      relaySecretHash: input.relaySecretHash,
      accessCodeHash: input.accessCodeHash,
      accessCodeExpiresAt: input.accessCodeExpiresAt,
      clientTokens: [],
      createdAt: input.createdAt,
      updatedAt: input.updatedAt,
    };
  }

  return {
    gatewayId: input.principalId,
    relayUrl: input.relayUrl,
    region: input.region,
    displayName: input.displayName,
    relaySecretHash: input.relaySecretHash,
    accessCodeHash: input.accessCodeHash,
    accessCodeExpiresAt: input.accessCodeExpiresAt,
    pairingSessionId: null,
    pairingSessionCodeHash: null,
    pairingSessionShortCodeLookup: null,
    clientTokens: [],
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
  };
}

async function mintClientToken(
  policy: RegistryBackendPolicy,
  record: PairPrincipalRecord,
  env: Env,
  clientLabel: string | null | undefined,
  now: string,
): Promise<{ record: PairPrincipalRecord; clientToken: string }> {
  const clientToken = generateClientToken(policy);
  return {
    clientToken,
    record: {
      ...record,
      clientTokens: [
        {
          hash: await sha256Hex(clientToken),
          label: clientLabel?.trim() || null,
          createdAt: now,
          lastUsedAt: null,
        },
        ...record.clientTokens,
      ].slice(0, parsePositiveInt(env.PAIR_CLIENT_TOKEN_MAX, PAIR_CLIENT_TOKEN_MAX_FALLBACK)),
      updatedAt: now,
    },
  };
}

function buildPairClaimResponse(
  policy: RegistryBackendPolicy,
  record: PairPrincipalRecord,
  clientToken: string,
): PairClaimResponse | HermesPairClaimResponse {
  return {
    [policy.principalParam]: recordPrincipalId(record, policy),
    relayUrl: record.relayUrl,
    clientToken,
    displayName: record.displayName,
    region: record.region,
  } as unknown as PairClaimResponse | HermesPairClaimResponse;
}

function pairRecordKey(policy: RegistryBackendPolicy, principalId: string): string {
  return `${policy.pairKeyPrefix}${principalId}`;
}

function pairingSessionKey(sessionId: string): string {
  return `pair-session:${sessionId}`;
}

function pairingSessionCodeKey(codeHash: string): string {
  return `pair-session-code:${codeHash}`;
}

function pairingSessionShortCodeKey(lookup: string): string {
  return `pair-session-short-code:${lookup}`;
}

function directAccessCodeLookupKey(codeHash: string): string {
  return `pair-access-code:${codeHash}`;
}

function putDirectAccessCodeLookup(
  kv: KVNamespace,
  codeHash: string,
  principalId: string,
  expiresAt: string,
): Promise<void> {
  return kv.put(directAccessCodeLookupKey(codeHash), principalId, {
    expirationTtl: expirationTtlSeconds(expiresAt),
  });
}

async function securePairingCodeLookup(env: Env, codeHash: string): Promise<string> {
  const secret = env.PAIRING_TICKET_SECRET?.trim() ?? '';
  if (!isSecurePairingSecretConfigured(secret)) {
    throw new Error('PAIRING_TICKET_SECRET must contain at least 32 characters for secure short-code pairing');
  }
  return hmacSha256Hex(secret, `clawket-short-code-v2:${codeHash}`);
}

async function relaySupportsSecurePairing(env: Env, relayUrl: string): Promise<boolean> {
  const healthUrl = buildRelayHealthUrl(relayUrl);
  if (!healthUrl) return false;
  try {
    const response = env.RELAY_SYNC_SERVICE
      ? await env.RELAY_SYNC_SERVICE.fetch(healthUrl, { method: 'GET' })
      : await fetch(healthUrl, { method: 'GET' });
    if (!response.ok) return false;
    const payload = await response.json() as { capabilities?: unknown };
    return Array.isArray(payload.capabilities)
      && payload.capabilities.includes(SECURE_PAIRING_V2_CAPABILITY);
  } catch {
    return false;
  }
}

function buildRelayHealthUrl(relayUrl: string): string | null {
  try {
    const parsed = new URL(relayUrl);
    parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : parsed.protocol === 'ws:' ? 'http:' : parsed.protocol;
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    parsed.pathname = '/v1/health';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

function isPairingSessionId(value: string): boolean {
  return /^ps_[a-f0-9]{64}$/.test(value);
}

async function readPairingSession(
  kv: KVNamespace,
  policy: RegistryBackendPolicy,
  sessionId: string,
): Promise<PairingSessionRecord | null> {
  if (!isPairingSessionId(sessionId)) return null;
  const raw = await kv.get(pairingSessionKey(sessionId));
  const parsed = safeParseJson<PairingSessionRecord | null>(raw, null);
  if (!parsed || parsed.sessionId !== sessionId || Date.parse(parsed.expiresAt) <= Date.now()) return null;
  if (!isValidSessionCiphertext(parsed.linkPayload)) return null;
  if (policy.wireProtocol === 'gateway' && !isValidSessionCiphertext(parsed.codePayload)) return null;
  if (parsed.shortCodeLookup != null && !isSha256Hex(parsed.shortCodeLookup)) return null;
  return parsed;
}

function readPairingSessionFate(kv: KVNamespace, sessionId: string): Promise<'used' | 'expired' | null> {
  return isPairingSessionId(sessionId) ? readCodeFate(kv, sessionId) : Promise.resolve(null);
}

/** Everything one invitation can be found by: its QR code, its link and its typed codes. */
function invitationLookups(record: PairPrincipalRecord): string[] {
  return [
    record.accessCodeHash,
    record.pairingSessionId,
    ...('gatewayId' in record ? [record.pairingSessionCodeHash, record.pairingSessionShortCodeLookup] : []),
  ].filter((item): item is string => Boolean(item));
}

function withoutPairingSession<T extends PairPrincipalRecord>(record: T): T {
  return 'gatewayId' in record
    ? { ...record, pairingSessionId: null, pairingSessionCodeHash: null, pairingSessionShortCodeLookup: null }
    : { ...record, pairingSessionId: undefined };
}

async function deletePairingSession(kv: KVNamespace, record: PairPrincipalRecord): Promise<void> {
  const deletes: Promise<void>[] = [];
  if (record.pairingSessionId) deletes.push(kv.delete(pairingSessionKey(record.pairingSessionId)));
  if ('gatewayId' in record) {
    const { pairingSessionCodeHash, pairingSessionShortCodeLookup } = record;
    if (pairingSessionCodeHash) deletes.push(kv.delete(pairingSessionCodeKey(pairingSessionCodeHash)));
    if (pairingSessionShortCodeLookup) {
      deletes.push(kv.delete(pairingSessionShortCodeKey(pairingSessionShortCodeLookup)));
    }
  }
  await Promise.all(deletes);
}

function isValidSessionCiphertext(value: unknown): value is PairingSessionCiphertext {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.nonce === 'string'
    && /^[A-Za-z0-9_-]{20,64}$/.test(candidate.nonce)
    && typeof candidate.ciphertext === 'string'
    && candidate.ciphertext.length >= 16
    && candidate.ciphertext.length <= PAIR_SESSION_MAX_CIPHERTEXT_LENGTH
    && /^[A-Za-z0-9_-]+$/.test(candidate.ciphertext);
}

function isSha256Hex(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}

function resolvePairingPublicBase(request: Request, env: Env): string {
  const configured = env.PAIR_PUBLIC_BASE_URL?.trim();
  if (configured) {
    try {
      const publicOrigin = new URL(configured).origin;
      const requestOrigin = new URL(request.url).origin;
      const official = resolveOfficialRelayService(requestOrigin);
      // Released Apps trust the old invitation origin. New Bridges normalize
      // their requests first; retained alias callers keep usable one-tap links.
      if (official?.role === 'registry' && official.backend === (env.RELAY_BACKEND ?? 'openclaw')
        && new URL(requestOrigin).hostname === official.legacyHostname
        && canonicalizeOfficialRelayUrl(requestOrigin) === publicOrigin) return requestOrigin;
      return publicOrigin;
    } catch {
      // Fall back to the current registry origin.
    }
  }
  return new URL(request.url).origin;
}

function resolveMaxAttempts(env: Env): number {
  return parsePositiveInt(env.PAIR_SESSION_RESOLVE_MAX_ATTEMPTS, PAIR_SESSION_RESOLVE_MAX_ATTEMPTS_FALLBACK);
}

function consumePairingResolveAttempt(request: Request, env: Env, policy: RegistryBackendPolicy): Promise<boolean> {
  return consumeAttempt(routesKv(env, policy), request, resolveMaxAttempts(env));
}

async function consumePairRegisterAttempt(request: Request, env: Env): Promise<boolean> {
  const sourceIp = request.headers.get('CF-Connecting-IP')?.trim() ?? '';
  const ipHash = await sha256Hex(sourceIp);
  const result = await env.PAIR_REGISTER_LIMITER.getByName(ipHash).consume(Date.now());
  return !result.allowed;
}

function generatePairingSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `ps_${Array.from(bytes).map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

function pairingRecordCorruptResponse(policy: RegistryBackendPolicy, principalId: string): Response {
  return errorResponse(
    'PAIRING_RECORD_CORRUPT',
    policy.errors.corruptRecordMessage(principalId),
    500,
  );
}

function generateAccessCode(): string {
  let code = '';
  while (code.length < ACCESS_CODE_LENGTH) {
    const randomBytes = crypto.getRandomValues(new Uint8Array(ACCESS_CODE_LENGTH));
    for (const byte of randomBytes) {
      if (byte >= ACCESS_CODE_RANDOM_LIMIT) continue;
      code += ACCESS_CODE_ALPHABET[byte % ACCESS_CODE_ALPHABET.length];
      if (code.length === ACCESS_CODE_LENGTH) break;
    }
  }
  return code;
}

function normalizeAccessCode(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().toUpperCase();
}

function generateRelaySecret(policy: RegistryBackendPolicy): string {
  return `${policy.relaySecretPrefix}${crypto.randomUUID().replace(/-/g, '')}${crypto.randomUUID().replace(/-/g, '')}`;
}

function generateClientToken(policy: RegistryBackendPolicy): string {
  return `${policy.clientTokenPrefix}${crypto.randomUUID().replace(/-/g, '')}${crypto.randomUUID().replace(/-/g, '')}`;
}

function appleAppSiteAssociationResponse(env: Env): Response {
  const appIds = splitCsv(env.APPLE_APP_IDS, ['C8TM82D73W.com.p697.clawket']);
  return jsonDocumentResponse({
    applinks: {
      details: appIds.map((appID) => ({
        appIDs: [appID],
        components: [{ '/': '/pair/*', comment: 'Clawket one-tap pairing' }],
      })),
    },
  });
}

function androidAssetLinksResponse(env: Env): Response {
  const packageName = env.ANDROID_APP_LINK_PACKAGE?.trim() || 'com.p697.clawket';
  const fingerprints = splitCsv(env.ANDROID_APP_LINK_SHA256_CERT_FINGERPRINTS, []);
  return jsonDocumentResponse(fingerprints.length === 0 ? [] : [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: packageName,
      sha256_cert_fingerprints: fingerprints,
    },
  }]);
}

function splitCsv(value: string | undefined, fallback: string[]): string[] {
  const values = value?.split(',').map((item) => item.trim()).filter(Boolean) ?? [];
  return values.length > 0 ? values : fallback;
}

function jsonDocumentResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=300',
    },
  });
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
  });
}

function handleCors(): Response {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(),
  });
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders())) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function corsHeaders(): Record<string, string> {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'authorization,content-type,x-relay-trace-id,x-clawket-admin-secret',
  };
}
