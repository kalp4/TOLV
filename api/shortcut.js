import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { formatCurrencyAmount, getCurrencyMeta, normalizeCurrencyCode } from '../src/currencies.js';

const DEFAULT_EXPENSE_CATEGORIES = [
  'Food',
  'Grocery',
  'Transport',
  'Shopping',
  'Entertainment',
  'Bills',
  'Other'
];
const DEFAULT_INCOME_CATEGORIES = [
  'Money In',
  'Other'
];
const DEFAULT_CATEGORIES = [...DEFAULT_EXPENSE_CATEGORIES, ...DEFAULT_INCOME_CATEGORIES];

const AMOUNT_KEYS = ['amount', 'amt', 'price', 'value', 'input', 'provided input', 'providedinput', 'number'];
const ACCOUNT_KEYS = ['wallet', 'selectedwallet', 'selected_wallet', 'account', 'selectedaccount', 'selected_account', 'wallets'];
const CATEGORY_KEYS = [
  'category', 'selectedcategory', 'selected_category', 'chosencategory', 'chosen_category', 'cat',
  'subcategory', 'expense_category', 'income_category', 'chosenitem', 'chosen item',
  'menuresult', 'menu result', 'item', 'categories'
];
const NOTE_KEYS = ['note', 'memo', 'description', 'comment', 'details'];
const TYPE_KEYS = ['type', 'selectedtype', 'selected_type', 'kind', 'types'];
const NON_AMOUNT_KEYS = new Set([
  'token', 'q', 'idempotency_key', 'request_id',
  ...ACCOUNT_KEYS,
  ...CATEGORY_KEYS,
  ...NOTE_KEYS,
  ...TYPE_KEYS
]);
const INCOME_CATEGORY_PATTERN = /income|allowance|salary|money\s*in/i;
const EXPENSE_TOKEN_PATTERN = /^(expense|spent|spend|debit|-)$/i;
const INCOME_TOKEN_PATTERN = /^(income|earned|earn|credit|\+)$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const MAX_BODY_BYTES = 64 * 1024;
const MAX_SHORTHAND_QUERY_LEN = 500;
const MAX_AMOUNT = 1_000_000_000;
const STRICT_NUMBER_PATTERN = /^[₹$€£]?\s*(\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3}|\d+)(\.\d+)?$/;

const META_CACHE_TTL_MS = Number(process.env.SHORTCUT_META_CACHE_MS ?? 120_000);
const META_CACHE_MAX = 1000;
const IDEMPOTENCY_TTL_MS = 5 * 60_000;
const IDEMPOTENCY_MAX = 2000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_BUCKETS = 5000;

let cachedSupabase = null;
let cachedSupabaseConfig = '';
const metaCache = new Map();
const idempotencyCache = new Map();
const idempotencyInflight = new Map();
const rateBuckets = new Map();
let cachedDistributedStore = null;
let cachedDistributedConfig = '';

function sanitizeEnvValue(raw) {
  return String(raw || '')
    .replace(/[\s\u200B-\u200D\uFEFF]+/g, '')
    .replace(/^(['"`])([\s\S]*)\1$/, '$2')
    .replace(/[\s\u200B-\u200D\uFEFF]+/g, '');
}

function hashTokenForKey(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex').slice(0, 32);
}

function decodeJwtClaims(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const decoded = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    return decoded && typeof decoded === 'object' ? decoded : null;
  } catch {
    return null;
  }
}

function extractSupabaseProjectRef(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    const match = host.match(/^([a-z0-9-]+)\.supabase\.co$/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function classifySupabaseKey(key, supabaseUrl = '') {
  const value = String(key || '');
  if (!value) {
    return { kind: 'missing', role: null, ref: null, length: 0, error: null };
  }
  if (/[•…*]|\.\.\./.test(value)) {
    return {
      kind: 'masked_or_truncated',
      role: null,
      ref: null,
      length: value.length,
      error: '⚠️ Configured server key appears masked or truncated — copy the full secret key from Supabase API Keys'
    };
  }
  if (value.startsWith('sb_publishable_')) {
    return {
      kind: 'sb_publishable',
      role: 'anon',
      ref: null,
      length: value.length,
      error: '⚠️ Configured server key is a publishable key (sb_publishable_); set an sb_secret_ key in Vercel instead'
    };
  }
  if (value.startsWith('sb_secret_')) {
    return {
      kind: 'sb_secret',
      role: 'service_role',
      ref: null,
      length: value.length,
      error: null
    };
  }
  const claims = value.startsWith('eyJ') ? decodeJwtClaims(value) : null;
  if (claims) {
    const role = typeof claims.role === 'string' ? claims.role : null;
    const ref = typeof claims.ref === 'string' ? claims.ref : null;
    const hostRef = extractSupabaseProjectRef(supabaseUrl);
    if (role === 'anon') {
      return {
        kind: 'legacy_jwt',
        role,
        ref,
        length: value.length,
        error: '⚠️ Configured server key is a legacy anon JWT; use an sb_secret_ key or legacy service_role JWT'
      };
    }
    if (ref && hostRef && ref !== hostRef) {
      return {
        kind: 'legacy_jwt',
        role,
        ref,
        length: value.length,
        error: '⚠️ Configured server JWT belongs to a different Supabase project than the configured URL'
      };
    }
    return { kind: 'legacy_jwt', role, ref, length: value.length, error: null };
  }
  return {
    kind: 'unknown',
    role: null,
    ref: null,
    length: value.length,
    error: null
  };
}

function resolveSupabaseServerConfig(env = process.env) {
  const rawSupabaseUrl = sanitizeEnvValue(env.SUPABASE_URL);
  const rawViteUrl = sanitizeEnvValue(env.VITE_SUPABASE_URL);
  const supabaseUrl = rawSupabaseUrl || rawViteUrl;
  const urlSource = rawSupabaseUrl ? 'SUPABASE_URL' : rawViteUrl ? 'VITE_SUPABASE_URL' : 'none';

  const serviceRoleKey = sanitizeEnvValue(env.SUPABASE_SERVICE_ROLE_KEY);
  const secretKey = sanitizeEnvValue(env.SUPABASE_SECRET_KEY);

  let supabaseKey = serviceRoleKey || secretKey;
  let keySource = serviceRoleKey ? 'SUPABASE_SERVICE_ROLE_KEY' : secretKey ? 'SUPABASE_SECRET_KEY' : 'none';

  const primaryMeta = classifySupabaseKey(serviceRoleKey, supabaseUrl);
  const secondaryMeta = classifySupabaseKey(secretKey, supabaseUrl);
  // If both env vars are set and SUPABASE_SERVICE_ROLE_KEY holds a non-secret/invalid value
  // while SUPABASE_SECRET_KEY is syntactically valid, prefer SUPABASE_SECRET_KEY.
  if (serviceRoleKey && secretKey && primaryMeta.error && !secondaryMeta.error) {
    console.warn('[shortcut] Active SUPABASE_SERVICE_ROLE_KEY appears invalid for server use; falling back to SUPABASE_SECRET_KEY');
    supabaseKey = secretKey;
    keySource = 'SUPABASE_SECRET_KEY';
  }

  let urlMatchesClientUrl = true;
  try {
    if (rawSupabaseUrl && rawViteUrl) {
      urlMatchesClientUrl =
        new URL(rawSupabaseUrl).hostname.toLowerCase() === new URL(rawViteUrl).hostname.toLowerCase();
    }
  } catch {
    urlMatchesClientUrl = rawSupabaseUrl === rawViteUrl;
  }

  return {
    supabaseUrl,
    supabaseKey,
    urlSource,
    keySource,
    bothUrlVarsSet: Boolean(rawSupabaseUrl && rawViteUrl),
    urlMatchesClientUrl,
    bothKeyVarsSet: Boolean(serviceRoleKey && secretKey),
    alternateKey: keySource === 'SUPABASE_SERVICE_ROLE_KEY' ? secretKey : serviceRoleKey,
    alternateUrl: rawViteUrl && !urlMatchesClientUrl ? rawViteUrl : '',
    keyMeta: classifySupabaseKey(supabaseKey, supabaseUrl),
    clientSupabaseUrl: rawViteUrl || rawSupabaseUrl,
    clientAnonKey: sanitizeEnvValue(env.VITE_SUPABASE_ANON_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY)
  };
}

function buildSupabaseClient(supabaseUrl, supabaseKey) {
  const isOpaqueApiKey =
    supabaseKey.startsWith('sb_secret_') || supabaseKey.startsWith('sb_publishable_');
  return createClient(supabaseUrl, supabaseKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false
    },
    ...(isOpaqueApiKey
      ? {
          global: {
            fetch: (input, init = {}) => {
              const headers = new Headers(input instanceof Request ? input.headers : undefined);
              if (init?.headers) {
                new Headers(init.headers).forEach((value, key) => headers.set(key, value));
              }
              if (!headers.has('apikey')) headers.set('apikey', supabaseKey);
              // Opaque sb_secret_/sb_publishable_ keys are not JWTs and must only travel in `apikey`.
              if (headers.get('authorization') === `Bearer ${supabaseKey}`) {
                headers.delete('authorization');
              }
              return fetch(input, { ...init, headers });
            }
          }
        }
      : {})
  });
}

function getSupabaseClient(supabaseUrl, supabaseKey) {
  const configKey = `${supabaseUrl}::${supabaseKey}`;
  if (!cachedSupabase || cachedSupabaseConfig !== configKey) {
    cachedSupabase = buildSupabaseClient(supabaseUrl, supabaseKey);
    cachedSupabaseConfig = configKey;
  }
  return cachedSupabase;
}

async function verifyAuthenticatedSession(authUrl, anonKey, authHeader) {
  const rawAuth = String(unwrapSingleElement(authHeader) || '').trim();
  const match = rawAuth.match(/^Bearer\s+(\S+)$/i);
  if (!match) return { ok: false, status: 401, error: 'Unauthorized' };
  const userJwt = match[1];
  if (!authUrl || !anonKey) {
    return { ok: false, status: 500, error: 'Missing Supabase client auth configuration for diagnostics' };
  }
  try {
    const authRes = await fetch(`${authUrl.replace(/\/$/, '')}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${userJwt}`
      }
    });
    if (!authRes.ok) return { ok: false, status: 401, error: 'Unauthorized' };
    const user = await authRes.json().catch(() => null);
    if (!user || typeof user.id !== 'string' || !user.id) {
      return { ok: false, status: 401, error: 'Unauthorized' };
    }
    return { ok: true, userId: user.id };
  } catch {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }
}

async function probeShortcutMetaRpc(url, key, token) {
  if (!url || !key) return { status: 500, error: 'Missing configuration' };
  const keyCheck = classifySupabaseKey(key, url);
  if (keyCheck.error) return { status: 500, error: keyCheck.error };
  const client = buildSupabaseClient(url, key);
  return fetchShortcutMetadata(client, token, { useCache: false });
}

async function handleDiagnosticRequest(req, res, config) {
  setSecurityHeaders(res, 'application/json; charset=utf-8');
  const authResult = await verifyAuthenticatedSession(
    config.clientSupabaseUrl,
    config.clientAnonKey,
    req.headers?.authorization
  );
  if (!authResult.ok) {
    return res.status(authResult.status).json({ ok: false, error: authResult.error });
  }

  const cleanToken = String(unwrapSingleElement(req.query?.token) || '').trim();
  if (!cleanToken) {
    return res.status(400).json({ ok: false, error: 'Missing Shortcut API Token' });
  }

  const diagnostics = {
    urlSource: config.urlSource,
    urlMatchesClientUrl: config.urlMatchesClientUrl,
    keySource: config.keySource,
    bothKeyVarsSet: config.bothKeyVarsSet,
    keyKind: config.keyMeta.kind,
    jwtRole: config.keyMeta.role,
    keyLength: config.keyMeta.length,
    alternateKeyWorks: false,
    clientUrlWorksWithServerKey: false
  };

  if (!config.supabaseUrl || !config.supabaseKey) {
    return res.status(500).json({
      ok: false,
      status: 500,
      error: 'Missing Supabase environment configuration',
      diagnostics
    });
  }

  if (config.keyMeta.error) {
    return res.status(500).json({
      ok: false,
      status: 500,
      error: config.keyMeta.error,
      diagnostics
    });
  }

  const primaryClient = getSupabaseClient(config.supabaseUrl, config.supabaseKey);
  let ownershipVerified = false;
  const ownershipRes = await primaryClient
    .from('user_settings')
    .select('user_id')
    .eq('user_id', authResult.userId)
    .eq('shortcut_token', cleanToken)
    .maybeSingle();

  if (!ownershipRes.error) {
    if (!ownershipRes.data) {
      return res.status(403).json({ ok: false, status: 403, error: 'Shortcut token does not belong to authenticated user' });
    }
    ownershipVerified = true;
  } else if (config.clientSupabaseUrl && config.clientAnonKey) {
    const rawAuth = String(unwrapSingleElement(req.headers?.authorization) || '').trim();
    const userClient = createClient(config.clientSupabaseUrl, config.clientAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: {
        fetch: (input, init = {}) => {
          const headers = new Headers(input instanceof Request ? input.headers : undefined);
          if (init?.headers) {
            new Headers(init.headers).forEach((value, key) => headers.set(key, value));
          }
          if (!headers.has('apikey')) headers.set('apikey', config.clientAnonKey);
          if (rawAuth) headers.set('Authorization', rawAuth);
          return fetch(input, { ...init, headers });
        }
      }
    });
    const userCheckRes = await userClient
      .from('user_settings')
      .select('user_id')
      .eq('user_id', authResult.userId)
      .eq('shortcut_token', cleanToken)
      .maybeSingle();

    if (!userCheckRes.error) {
      if (!userCheckRes.data) {
        return res.status(403).json({ ok: false, status: 403, error: 'Shortcut token does not belong to authenticated user' });
      }
      ownershipVerified = true;
    }
  }

  if (!ownershipVerified) {
    return res.status(500).json({
      ok: false,
      status: 500,
      error: ownershipRes.error?.message || 'Unable to verify shortcut token ownership',
      diagnostics
    });
  }

  const primary = await fetchShortcutMetadata(
    primaryClient,
    cleanToken,
    { useCache: false }
  );

  if (!primary.error) {
    const types = Array.isArray(primary.raw?.types) && primary.raw.types.length > 0
      ? primary.raw.types
      : ['Expense', 'Income'];
    return res.status(200).json({
      ok: true,
      status: 200,
      types,
      walletCount: Array.isArray(primary.accounts) ? primary.accounts.length : 0,
      categoryCount: Array.isArray(primary.categories) ? primary.categories.length : 0,
      diagnostics
    });
  }

  if (config.alternateKey) {
    const altKeyRes = await probeShortcutMetaRpc(config.supabaseUrl, config.alternateKey, cleanToken);
    diagnostics.alternateKeyWorks = !altKeyRes.error;
  }
  if (config.alternateUrl) {
    const altUrlRes = await probeShortcutMetaRpc(config.alternateUrl, config.supabaseKey, cleanToken);
    diagnostics.clientUrlWorksWithServerKey = !altUrlRes.error;
  }

  return res.status(primary.status).json({
    ok: false,
    status: primary.status,
    error: primary.error,
    diagnostics
  });
}

function getRateLimitMax() {
  const raw = process.env.SHORTCUT_RATE_LIMIT_MAX;
  if (raw === undefined || raw === '') return 120;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 120;
}

function getIpRateLimitMax() {
  const raw = process.env.SHORTCUT_IP_RATE_LIMIT_MAX;
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 120;
  }
  return getRateLimitMax();
}

function getClientIp(req) {
  const forwarded = req?.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const first = forwarded.split(',')[0].trim();
    if (first) return first;
  } else if (Array.isArray(forwarded) && forwarded.length > 0) {
    const first = String(forwarded[0] || '').split(',')[0].trim();
    if (first) return first;
  }
  const realIp = req?.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  return req?.socket?.remoteAddress || req?.connection?.remoteAddress || 'unknown';
}

function createMemoryRateLimitStore() {
  return {
    async increment(bucketKey, windowMs) {
      const now = Date.now();
      const entry = rateBuckets.get(bucketKey);
      if (!entry || now >= entry.resetAt) {
        if (rateBuckets.size >= RATE_LIMIT_MAX_BUCKETS) {
          const oldestKey = rateBuckets.keys().next().value;
          if (oldestKey !== undefined) rateBuckets.delete(oldestKey);
        }
        const resetAt = now + windowMs;
        rateBuckets.set(bucketKey, { count: 1, resetAt });
        return { count: 1, resetAt };
      }
      entry.count += 1;
      return { count: entry.count, resetAt: entry.resetAt };
    }
  };
}

function createUpstashRateLimitStore(restUrl, restToken, fallbackStore) {
  const cleanUrl = String(restUrl).replace(/\/+$/, '');
  return {
    async increment(bucketKey, windowMs) {
      const now = Date.now();
      const key = `tolv:rl:${bucketKey}`;
      try {
        const res = await fetch(`${cleanUrl}/pipeline`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${restToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify([
            ['INCR', key],
            ['PTTL', key]
          ]),
          signal: AbortSignal.timeout(1500)
        });
        if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
        const results = await res.json();
        const count = Number(results?.[0]?.result ?? 0);
        const pttl = Number(results?.[1]?.result ?? -1);
        let ttlMs = pttl;
        if (count === 1 || pttl < 0) {
          ttlMs = windowMs;
          await fetch(`${cleanUrl}/pexpire/${encodeURIComponent(key)}/${windowMs}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${restToken}` },
            signal: AbortSignal.timeout(1500)
          }).catch(() => {});
        }
        if (Number.isFinite(count) && count > 0) {
          return { count, resetAt: now + Math.max(1000, ttlMs) };
        }
      } catch (err) {
        console.warn('[shortcut] Distributed rate limiter fallback to memory:', err?.message || err);
      }
      return fallbackStore.increment(bucketKey, windowMs);
    }
  };
}

const memoryRateLimitStore = createMemoryRateLimitStore();

function getRateLimitStore() {
  const restUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
  const restToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
  if (!restUrl || !restToken) return memoryRateLimitStore;
  const cfg = `${restUrl}::${restToken}`;
  if (!cachedDistributedStore || cachedDistributedConfig !== cfg) {
    cachedDistributedStore = createUpstashRateLimitStore(restUrl, restToken, memoryRateLimitStore);
    cachedDistributedConfig = cfg;
  }
  return cachedDistributedStore;
}

async function checkRateLimit(bucketKey, limit = getRateLimitMax()) {
  if (limit === 0) return { allowed: true, retryAfterSec: 0 };
  const store = getRateLimitStore();
  const { count, resetAt } = await store.increment(bucketKey, RATE_LIMIT_WINDOW_MS);
  if (count > limit) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function setSecurityHeaders(res, contentType = 'text/plain; charset=utf-8') {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeForComparison(value) {
  return String(value || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .trim()
    .toLowerCase();
}

function unwrapSingleElement(value) {
  return Array.isArray(value) && value.length === 1 ? unwrapSingleElement(value[0]) : value;
}

function isScalarCandidate(value) {
  const scalar = unwrapSingleElement(value);
  if (scalar === undefined || scalar === null || Array.isArray(scalar) || typeof scalar === 'object') return false;
  const text = String(scalar).trim();
  if (!text || text.includes('\n')) return false;
  // Reject concatenated menu list dumps when the full category catalog is passed as text.
  return (
    !(text.includes('Food') && text.includes('Grocery') && text.includes('Transport')) &&
    !(text.includes('Food & Drinks') && text.includes('Groceries'))
  );
}

function parsePositiveMoney(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > MAX_AMOUNT) return 0;
    return Math.round(raw * 1000) / 1000;
  }
  const text = String(raw ?? '').trim();
  if (!text) return 0;
  const match = text.match(STRICT_NUMBER_PATTERN);
  if (!match) return 0;
  const value = Number(match[1].replace(/,/g, '') + (match[2] || ''));
  if (!Number.isFinite(value) || value <= 0 || value > MAX_AMOUNT) return 0;
  return Math.round(value * 1000) / 1000;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body exceeds maximum allowed size');
    this.name = 'PayloadTooLargeError';
    this.statusCode = 413;
  }
}

async function readRequestBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) {
      if (req.body.byteLength > MAX_BODY_BYTES) throw new PayloadTooLargeError();
      return req.body.toString('utf8');
    }
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > MAX_BODY_BYTES) throw new PayloadTooLargeError();
      return req.body;
    }
    if (typeof req.body === 'object') {
      const serialized = JSON.stringify(req.body);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_BODY_BYTES) throw new PayloadTooLargeError();
      return req.body;
    }
    return req.body;
  }

  if (
    req.readableEnded ||
    req.destroyed ||
    (req.method === 'GET' && !req.headers['content-length'] && !req.headers['transfer-encoding'])
  ) {
    return '';
  }

  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY_BYTES) {
    if (typeof req.resume === 'function') req.resume();
    throw new PayloadTooLargeError();
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        settled = true;
        if (typeof req.resume === 'function') req.resume();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(chunks.length ? Buffer.concat(chunks, totalBytes).toString('utf8') : '');
      }
    });

    req.on('error', () => {
      if (!settled) {
        settled = true;
        resolve('');
      }
    });
  });
}

function sanitizeNormalizedEntries(source, target) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return;
  for (const [key, val] of Object.entries(source)) {
    const cleanKey = String(key).trim().toLowerCase();
    if (!cleanKey || FORBIDDEN_KEYS.has(cleanKey)) continue;
    target[cleanKey] = unwrapSingleElement(val);
  }
}

function parseNormalizedPayload(rawBody, query = {}) {
  let parsed = {};
  if (typeof rawBody === 'object' && rawBody !== null && !Buffer.isBuffer(rawBody)) {
    if (!Array.isArray(rawBody)) parsed = rawBody;
  } else if (typeof rawBody === 'string') {
    const trimmed = rawBody.trim();
    if (trimmed.startsWith('{')) {
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsed = obj;
      } catch {
        parsed = {};
      }
    } else if (trimmed.startsWith('[')) {
      parsed = {};
    } else if (trimmed.includes('=')) {
      try {
        parsed = Object.fromEntries(new URLSearchParams(trimmed).entries());
      } catch {
        parsed = {};
      }
    } else if (/^\d+(\.\d+)?$/.test(trimmed)) {
      parsed = { amount: trimmed };
    }
  }

  const normalized = Object.create(null);
  sanitizeNormalizedEntries(query, normalized);
  sanitizeNormalizedEntries(parsed, normalized);
  return normalized;
}

function extractAmount(payload) {
  for (const key of AMOUNT_KEYS) {
    const value = parsePositiveMoney(payload[key]);
    if (value > 0) return value;
  }

  for (const [key, val] of Object.entries(payload)) {
    if (NON_AMOUNT_KEYS.has(key)) continue;
    const value = parsePositiveMoney(val);
    if (value > 0) return value;
  }
  return 0;
}

function extractShorthandAmount(rawQuery) {
  const tokens = String(rawQuery || '').trim().split(/\s+/).filter(Boolean);
  const candidates = [];

  for (const token of tokens) {
    const match = token.match(/^([+-]?[₹$€£]?)(\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3}|\d+)(\.\d+)?$/);
    if (!match) continue;
    const value = Number(match[2].replace(/,/g, '') + (match[3] || ''));
    if (Number.isFinite(value) && value > 0 && value <= MAX_AMOUNT) {
      const prefix = match[1] || '';
      const sign = prefix.startsWith('+') ? '+' : prefix.startsWith('-') ? '-' : '';
      candidates.push({
        rawToken: token,
        value: Math.round(value * 1000) / 1000,
        hasPrefix: Boolean(prefix),
        sign
      });
    }
  }

  if (candidates.length === 0) {
    if (/\d,\d/.test(rawQuery)) return null;
    const fallback = String(rawQuery || '').match(/(\d+(?:\.\d+)?)/);
    if (!fallback) return null;
    const value = Number(fallback[1]);
    return Number.isFinite(value) && value > 0 && value <= MAX_AMOUNT
      ? { rawToken: fallback[0], value: Math.round(value * 1000) / 1000, sign: '' }
      : null;
  }

  const explicit = candidates.find((candidate) => candidate.hasPrefix);
  if (explicit) return explicit;
  return candidates.length > 1 ? [...candidates].sort((a, b) => b.value - a.value)[0] : candidates[0];
}

function normalizeTransactionType(rawType, queryText = '', amountPick = null) {
  const scalar = unwrapSingleElement(rawType);
  if (Array.isArray(scalar)) return 'expense';

  const text = String(scalar || '').trim().toLowerCase();
  if (text.includes('expense') && text.includes('income')) return 'expense';
  if (EXPENSE_TOKEN_PATTERN.test(text) || text.startsWith('expense') || text.startsWith('spent')) return 'expense';
  if (INCOME_TOKEN_PATTERN.test(text) || text.startsWith('income') || text.startsWith('earn')) return 'income';

  if (amountPick?.sign === '+') return 'income';
  if (amountPick?.sign === '-') return 'expense';

  const queryLower = String(queryText || '').trim().toLowerCase();
  return queryLower.startsWith('+') || /\b(income|earned|earn|received|salary|allowance|money\s+in)\b/.test(queryLower)
    ? 'income'
    : 'expense';
}

function extractCategoryName(entry) {
  if (entry === undefined || entry === null) return '';
  const raw = typeof entry === 'object' ? entry.name : entry;
  return String(raw ?? '').trim();
}

function dedupeCategoryNames(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const list = [];
  for (const item of items) {
    const name = extractCategoryName(item);
    if (!name) continue;
    const key = normalizeForComparison(name) || name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(name);
  }
  return list;
}

function buildCategoryCatalog(data) {
  const hasExplicitTypedLists =
    Array.isArray(data?.expense_categories) || Array.isArray(data?.income_categories);

  if (hasExplicitTypedLists) {
    const expenseCategories = dedupeCategoryNames(data.expense_categories);
    const incomeCategories = dedupeCategoryNames(data.income_categories);
    const categories = Array.isArray(data?.categories)
      ? dedupeCategoryNames([...data.categories, ...expenseCategories, ...incomeCategories])
      : dedupeCategoryNames([...expenseCategories, ...incomeCategories]);
    return { categories, expenseCategories, incomeCategories };
  }

  // Only fall back to built-in defaults when the RPC omitted categories altogether;
  // an explicit array (even empty or custom-only) reflects the user's actual categories.
  if (!Array.isArray(data?.categories)) {
    return {
      categories: dedupeCategoryNames(DEFAULT_CATEGORIES),
      expenseCategories: [...DEFAULT_EXPENSE_CATEGORIES],
      incomeCategories: [...DEFAULT_INCOME_CATEGORIES]
    };
  }

  const categories = dedupeCategoryNames(data.categories);
  const typedExpenses = [];
  const typedIncomes = [];
  let hasExplicitEntryTypes = false;

  for (const entry of data.categories) {
    if (entry && typeof entry === 'object' && (entry.type === 'expense' || entry.type === 'income')) {
      hasExplicitEntryTypes = true;
      const name = extractCategoryName(entry);
      if (!name) continue;
      if (entry.type === 'income') typedIncomes.push(name);
      else typedExpenses.push(name);
    }
  }

  return {
    categories,
    expenseCategories: hasExplicitEntryTypes
      ? dedupeCategoryNames(typedExpenses)
      : categories.filter((c) => !INCOME_CATEGORY_PATTERN.test(String(c))),
    incomeCategories: hasExplicitEntryTypes
      ? dedupeCategoryNames(typedIncomes)
      : categories.filter((c) => INCOME_CATEGORY_PATTERN.test(String(c)))
  };
}

function findExactOrPartialMatch(candidate, items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  const rawCandidate = String(candidate || '').trim().toLowerCase();
  if (!rawCandidate) return '';

  const exactRaw = items.find((item) => String(item || '').trim().toLowerCase() === rawCandidate);
  if (exactRaw) return exactRaw;

  const cleanCandidate = normalizeForComparison(candidate);
  if (!cleanCandidate) return '';

  const exactClean = items.find((item) => normalizeForComparison(item) === cleanCandidate);
  if (exactClean) return exactClean;

  return (
    items.find((item) => {
      const cleanItem = normalizeForComparison(item);
      if (!cleanItem) return false;
      const firstWord = cleanItem.split(/[\s&/]+/)[0];
      return (
        cleanItem.includes(cleanCandidate) ||
        cleanCandidate.includes(cleanItem) ||
        (firstWord.length >= 3 && cleanCandidate === firstWord)
      );
    }) || ''
  );
}

function resolveAccount(payload, payloadValues, dbAccounts) {
  for (const key of ACCOUNT_KEYS) {
    if (!isScalarCandidate(payload[key])) continue;
    const match = findExactOrPartialMatch(payload[key], dbAccounts);
    return { account: match || String(unwrapSingleElement(payload[key])).trim(), matched: Boolean(match) };
  }
  for (const val of payloadValues) {
    if (!isScalarCandidate(val)) continue;
    const match = findExactOrPartialMatch(val, dbAccounts);
    if (match) return { account: match, matched: true };
  }
  return { account: dbAccounts[0] || 'UPI', matched: true };
}

function resolveCategory(payload, payloadValues, meta, matchedAccount, type) {
  const allCategories = Array.isArray(meta) ? meta : meta?.categories || [];
  const typedCategories = Array.isArray(meta)
    ? allCategories
    : type === 'income'
    ? meta?.incomeCategories || []
    : meta?.expenseCategories || [];
  const searchLists = typedCategories.length > 0 ? [typedCategories, allCategories] : [allCategories];

  const matchCategory = (text) => {
    for (const list of searchLists) {
      const hit = findExactOrPartialMatch(text, list);
      if (hit) return hit;
    }
    return '';
  };

  const isIgnoredToken = (text) =>
    normalizeForComparison(text) === normalizeForComparison(matchedAccount) ||
    EXPENSE_TOKEN_PATTERN.test(text) ||
    INCOME_TOKEN_PATTERN.test(text);

  for (const key of CATEGORY_KEYS) {
    if (!isScalarCandidate(payload[key])) continue;
    const text = String(unwrapSingleElement(payload[key])).trim();
    if (isIgnoredToken(text)) continue;
    const match = matchCategory(text);
    return { category: match || text, matched: Boolean(match) };
  }

  for (const val of payloadValues) {
    if (!isScalarCandidate(val)) continue;
    const text = String(unwrapSingleElement(val)).trim();
    if (isIgnoredToken(text) || parsePositiveMoney(text) > 0) continue;
    const match = matchCategory(text);
    if (match) return { category: match, matched: true };
  }

  if (type === 'income') {
    const fallback = Array.isArray(meta)
      ? allCategories.find((c) => INCOME_CATEGORY_PATTERN.test(String(c))) || ''
      : typedCategories[0] || '';
    return { category: fallback, matched: true };
  }

  const fallback = Array.isArray(meta)
    ? allCategories.find((c) => !INCOME_CATEGORY_PATTERN.test(String(c))) || allCategories[0] || ''
    : typedCategories[0] || '';
  return { category: fallback, matched: true };
}

function formatSummaryBanner(
  data,
  fallbackAmount,
  fallbackAccount,
  selectedCategory,
  type = 'expense',
  fallbackCurrency = 'INR'
) {
  let result = data;
  if (typeof result === 'string') {
    try { result = JSON.parse(result); } catch { return result; }
  }
  if (result?.error) return `⚠️ ${result.error}`;

  const currencyCode = normalizeCurrencyCode(
    result?.wallet_currency || result?.currency || fallbackCurrency || 'INR',
    'INR'
  );
  const currencyMeta = getCurrencyMeta(currencyCode);
  const amount = Number(result?.amount ?? fallbackAmount ?? 0);
  const absAmount = Math.abs(amount);
  const hasFraction = Math.abs(absAmount % 1) > 1e-9;
  const formattedAmt = formatCurrencyAmount(absAmount, currencyCode, {
    minimumFractionDigits: hasFraction ? currencyMeta.decimals : 0,
    maximumFractionDigits: currencyMeta.decimals,
    signed: false
  });
  const accountName = String(result?.wallet_name || result?.wallet || fallbackAccount || 'Account').trim();
  const categoryName = String(selectedCategory || result?.category_name || result?.category || '').trim();
  const newBalance = result?.new_balance ?? result?.balance;
  const isIncome = normalizeTransactionType(result?.type || type) === 'income';
  const sign = isIncome ? '+' : '-';
  const badge = isIncome ? '💰' : '✅';
  const categorySuffix = categoryName ? ` • ${categoryName}` : '';

  if (newBalance !== undefined && newBalance !== null && !isNaN(Number(newBalance))) {
    const formattedBalance = formatCurrencyAmount(Number(newBalance), currencyCode, {
      minimumFractionDigits: currencyMeta.decimals,
      maximumFractionDigits: currencyMeta.decimals,
      signed: true
    });
    return `${badge} ${sign}${formattedAmt}${categorySuffix}\n💳 ${accountName}: ${formattedBalance}`;
  }
  return `${badge} ${sign}${formattedAmt} logged to ${accountName}${categorySuffix}`;
}

async function fetchShortcutMetadata(supabase, token, { useCache = false } = {}) {
  const now = Date.now();
  const cacheKey = hashTokenForKey(token);
  if (useCache && META_CACHE_TTL_MS > 0) {
    const cached = metaCache.get(cacheKey);
    if (cached && now < cached.expiresAt) {
      return { ...cached.value, fromCache: true };
    }
  }

  const { data, error } = await supabase.rpc('shortcut_get_meta', { p_token: token });
  if (error) {
    console.error('[shortcut] shortcut_get_meta error:', error.message);
    return { status: 500, error: error.message };
  }
  let parsedData = data;
  if (typeof parsedData === 'string') {
    try { parsedData = JSON.parse(parsedData); } catch {}
  }
  if (parsedData?.error) {
    const errMsg = String(parsedData.error);
    const isAuthError = /invalid.*token|unauthorized|missing.*token/i.test(errMsg);
    return { status: isAuthError ? 401 : 400, error: errMsg };
  }

  const accounts =
    Array.isArray(parsedData?.wallets) && parsedData.wallets.length > 0
      ? parsedData.wallets
      : ['UPI', 'Cash'];
  const { categories, expenseCategories, incomeCategories } = buildCategoryCatalog(parsedData);
  const result = {
    status: 200,
    raw: parsedData,
    accounts,
    categories,
    expenseCategories,
    incomeCategories,
    fromCache: false
  };

  if (META_CACHE_TTL_MS > 0) {
    if (metaCache.size >= META_CACHE_MAX) {
      const oldestKey = metaCache.keys().next().value;
      if (oldestKey !== undefined) metaCache.delete(oldestKey);
    }
    metaCache.set(cacheKey, { expiresAt: now + META_CACHE_TTL_MS, value: result });
  }

  return result;
}

function getIdempotencyCached(key) {
  if (!key) return null;
  const hit = idempotencyCache.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) {
    idempotencyCache.delete(key);
    return null;
  }
  return hit.body;
}

function storeIdempotencyCached(key, body) {
  if (!key) return;
  if (idempotencyCache.size >= IDEMPOTENCY_MAX) {
    const oldestKey = idempotencyCache.keys().next().value;
    if (oldestKey !== undefined) idempotencyCache.delete(oldestKey);
  }
  idempotencyCache.set(key, { expiresAt: Date.now() + IDEMPOTENCY_TTL_MS, body });
}

async function executeShortcutRpc(
  supabase,
  { token, amount, account, category, type, note, idempotencyKey, fallbackCurrency = 'INR' }
) {
  // Embed [cat:Name] so client synchronization heals category_id if SQL RPC uses a fallback.
  const taggedNote = category ? (note ? `${note} [cat:${category}]` : `[cat:${category}]`) : note;
  const { data, error } = await supabase.rpc('shortcut_quick_log', {
    p_token: token,
    p_amount: amount,
    p_wallet_name: account,
    p_category_name: category,
    p_type: type,
    p_note: taggedNote
  });

  if (error) {
    console.error('[shortcut] RPC error:', error.message);
    return { status: 500, body: '⚠️ Unable to log transaction' };
  }
  let parsedData = data;
  if (typeof parsedData === 'string') {
    try { parsedData = JSON.parse(parsedData); } catch {}
  }
  const summary = formatSummaryBanner(parsedData, amount, account, category, type, fallbackCurrency);
  if (parsedData?.error) {
    const errMsg = String(parsedData.error);
    const isAuthError = /invalid.*token|unauthorized|missing.*token/i.test(errMsg);
    return { status: isAuthError ? 401 : 400, body: summary };
  }
  storeIdempotencyCached(idempotencyKey, summary);
  return { status: 200, body: summary };
}

async function commitShortcutEntry(supabase, res, params) {
  const { idempotencyKey } = params;
  if (idempotencyKey) {
    const replay = getIdempotencyCached(idempotencyKey);
    if (replay) return res.status(200).send(replay);
    const inflight = idempotencyInflight.get(idempotencyKey);
    if (inflight) {
      const shared = await inflight;
      return res.status(shared.status).send(shared.body);
    }
    const promise = executeShortcutRpc(supabase, params).finally(() => {
      idempotencyInflight.delete(idempotencyKey);
    });
    idempotencyInflight.set(idempotencyKey, promise);
    const result = await promise;
    return res.status(result.status).send(result.body);
  }
  const result = await executeShortcutRpc(supabase, params);
  return res.status(result.status).send(result.body);
}

export function __resetShortcutCachesForTest() {
  metaCache.clear();
  idempotencyCache.clear();
  idempotencyInflight.clear();
  rateBuckets.clear();
  cachedSupabase = null;
  cachedSupabaseConfig = '';
  cachedDistributedStore = null;
  cachedDistributedConfig = '';
}

function setDeprecationWarning(res, message) {
  res.setHeader('Deprecation', 'true');
  res.setHeader('Warning', `299 - "${message}"`);
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    setSecurityHeaders(res, 'application/json; charset=utf-8');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // Enforce IP-based rate limit prior to body parsing or any Supabase call to prevent invalid-token spraying.
  const clientIp = getClientIp(req);
  const ipRate = await checkRateLimit(`ip:${clientIp}`, getIpRateLimitMax());
  if (!ipRate.allowed) {
    setSecurityHeaders(res);
    res.setHeader('Retry-After', String(ipRate.retryAfterSec));
    return res.status(429).send('⚠️ Too many requests. Please slow down.');
  }

  const config = resolveSupabaseServerConfig(process.env);
  if (req.method === 'GET' && unwrapSingleElement(req.query?.diagnose) === '1') {
    return handleDiagnosticRequest(req, res, config);
  }

  const { supabaseUrl, supabaseKey } = config;
  if (!supabaseUrl || !supabaseKey) {
    setSecurityHeaders(res);
    return res.status(500).send('⚠️ Missing Supabase environment configuration');
  }
  if (config.keyMeta.error) {
    console.error('[shortcut] Invalid server key configuration:', config.keyMeta.kind);
    setSecurityHeaders(res);
    return res.status(500).send(config.keyMeta.error);
  }

  let rawBody;
  try {
    rawBody = await readRequestBody(req);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      setSecurityHeaders(res);
      return res.status(413).send('⚠️ Request payload exceeds 64 KB limit');
    }
    setSecurityHeaders(res);
    return res.status(400).send('⚠️ Unable to read request body');
  }

  const payload = parseNormalizedPayload(rawBody, req.query || {});
  const headerToken = unwrapSingleElement(req.headers['x-shortcut-token']);
  const queryToken = unwrapSingleElement(req.query?.token);
  const token = headerToken || payload.token;
  const usedQueryToken = !headerToken && Boolean(queryToken);

  if (!token) {
    setSecurityHeaders(res);
    return res.status(401).send('⚠️ Missing Shortcut API Token');
  }

  const cleanToken = String(token).trim();
  if (!cleanToken) {
    setSecurityHeaders(res);
    return res.status(401).send('⚠️ Missing Shortcut API Token');
  }

  if (usedQueryToken) {
    setDeprecationWarning(res, 'Query token parameter is deprecated; pass X-Shortcut-Token header instead.');
    console.warn('[shortcut] Deprecated query-string token usage; prefer X-Shortcut-Token header');
  }

  const tokenHash = hashTokenForKey(cleanToken);
  const tokenRate = await checkRateLimit(`token:${tokenHash}`, getRateLimitMax());
  if (!tokenRate.allowed) {
    setSecurityHeaders(res);
    res.setHeader('Retry-After', String(tokenRate.retryAfterSec));
    return res.status(429).send('⚠️ Too many requests. Please slow down.');
  }

  const supabase = getSupabaseClient(supabaseUrl, supabaseKey);
  const extractedAmount = extractAmount(payload);
  const rawTypeArg = payload.type ?? payload.selectedtype ?? payload.selected_type ?? payload.kind ?? payload.types ?? '';
  const rawIdempotencyKey = req.headers['idempotency-key'] || payload.idempotency_key || payload.request_id || '';
  const scopedIdemKey = rawIdempotencyKey ? `${tokenHash}::${String(rawIdempotencyKey).trim()}` : '';

  const payloadValues = Object.entries(payload)
    .filter(([k]) => k !== 'token' && k !== 'q' && k !== 'idempotency_key' && k !== 'request_id')
    .map(([, v]) => v);

  const hasShorthandQuery =
    extractedAmount === 0 && payload.q !== undefined && String(payload.q).trim() !== '';

  const isLegacyGetMutation =
    req.method === 'GET' && (extractedAmount > 0 || hasShorthandQuery);

  if (isLegacyGetMutation) {
    if (process.env.ALLOW_LEGACY_GET_SHORTCUT === 'false') {
      setSecurityHeaders(res);
      res.setHeader('Allow', 'POST');
      return res.status(405).send('⚠️ State-mutating GET shortcuts are disabled. Use POST with X-Shortcut-Token.');
    }
    setDeprecationWarning(res, 'State-mutating GET shortcut calls are deprecated; use POST with X-Shortcut-Token.');
    console.warn('[shortcut] Deprecated state-mutating GET request; prefer POST with X-Shortcut-Token');
  }

  // Mode 1: Structured POST payload or explicit amount query parameter.
  if ((req.method === 'POST' && !hasShorthandQuery) || extractedAmount > 0) {
    setSecurityHeaders(res);
    if (!extractedAmount || extractedAmount <= 0) {
      return res.status(400).send('⚠️ Enter a valid amount greater than 0');
    }

    const replay = getIdempotencyCached(scopedIdemKey);
    if (replay) return res.status(200).send(replay);

    let meta = await fetchShortcutMetadata(supabase, cleanToken, { useCache: true });
    if (meta.error) return res.status(meta.status).send(`⚠️ ${meta.error}`);

    let resolvedType = normalizeTransactionType(rawTypeArg);
    if (!isScalarCandidate(rawTypeArg)) {
      if (payloadValues.some((v) => isScalarCandidate(v) && /^(expense|spent|spend|-)$/i.test(String(unwrapSingleElement(v)).trim()))) {
        resolvedType = 'expense';
      } else if (payloadValues.some((v) => isScalarCandidate(v) && /^(income|earned|earn|\+)$/i.test(String(unwrapSingleElement(v)).trim()))) {
        resolvedType = 'income';
      }
    }

    let accountPick = resolveAccount(payload, payloadValues, meta.accounts);
    let categoryPick = resolveCategory(payload, payloadValues, meta, accountPick.account, resolvedType);

    // Refresh stale metadata cache once if a user-provided account or category did not match.
    if (meta.fromCache && (!accountPick.matched || !categoryPick.matched)) {
      const freshMeta = await fetchShortcutMetadata(supabase, cleanToken, { useCache: false });
      if (!freshMeta.error) {
        meta = freshMeta;
        accountPick = resolveAccount(payload, payloadValues, meta.accounts);
        categoryPick = resolveCategory(payload, payloadValues, meta, accountPick.account, resolvedType);
      }
    }

    const fallbackCurrency =
      meta?.raw?.wallet_currencies?.[accountPick.account] || meta?.raw?.currency || 'INR';

    return commitShortcutEntry(supabase, res, {
      token: cleanToken,
      amount: extractedAmount,
      account: accountPick.account,
      category: categoryPick.category,
      type: resolvedType,
      note: String(payload.note || '').trim(),
      idempotencyKey: scopedIdemKey,
      fallbackCurrency
    });
  }

  // Mode 2: Natural-language single-line query via POST ({ q }) or legacy GET (?q=...).
  if (hasShorthandQuery) {
    setSecurityHeaders(res);
    const rawQuery = String(payload.q).trim();
    if (rawQuery.length > MAX_SHORTHAND_QUERY_LEN) {
      return res.status(400).send('⚠️ Shorthand query is too long');
    }

    const replay = getIdempotencyCached(scopedIdemKey);
    if (replay) return res.status(200).send(replay);

    const amountPick = extractShorthandAmount(rawQuery);
    if (!amountPick) {
      return res.status(400).send('⚠️ Enter an amount (e.g. 150 cash food or +500 cash)');
    }

    let meta = await fetchShortcutMetadata(supabase, cleanToken, { useCache: true });
    if (meta.error) return res.status(meta.status).send(`⚠️ ${meta.error}`);

    const resolvedType = normalizeTransactionType(rawTypeArg, rawQuery, amountPick);
    const baseRemaining = rawQuery
      .replace(new RegExp(`(^|\\s)${escapeRegex(amountPick.rawToken)}(?=\\s|$)`), '$1')
      .replace(/^[+-]\s*/, '')
      .replace(/\b(spent|spend|expense|earned|earn|income)\b/gi, '')
      .trim();

    const matchShorthandMeta = (activeMeta) => {
      let rem = baseRemaining;
      const sortedAccounts = [...activeMeta.accounts].sort((a, b) => String(b).length - String(a).length);
      const foundAccount = sortedAccounts.find((acct) => {
        const raw = String(acct || '').trim().toLowerCase();
        const clean = normalizeForComparison(acct);
        return (
          (raw && new RegExp(`(^|\\s)${escapeRegex(raw)}(?=\\s|$)`, 'i').test(rem.toLowerCase())) ||
          (clean && new RegExp(`(^|\\s)${escapeRegex(clean)}(?=\\s|$)`, 'i').test(normalizeForComparison(rem)))
        );
      });
      const matchedAcct = foundAccount || activeMeta.accounts[0];

      if (foundAccount) {
        const stripTarget = normalizeForComparison(foundAccount) || String(foundAccount).trim();
        rem = rem
          .replace(new RegExp(`(^|\\s)${escapeRegex(String(foundAccount).trim())}(?=\\s|$)`, 'ig'), '$1')
          .replace(new RegExp(`(^|\\s)${escapeRegex(stripTarget)}(?=\\s|$)`, 'ig'), '$1')
          .trim();
      }

      const primaryCats =
        resolvedType === 'income' ? activeMeta.incomeCategories : activeMeta.expenseCategories;
      const primarySet = new Set(primaryCats);
      const sortedCategories = [
        ...[...primaryCats].sort((a, b) => String(b).length - String(a).length),
        ...activeMeta.categories
          .filter((c) => !primarySet.has(c))
          .sort((a, b) => String(b).length - String(a).length)
      ];
      let matchedFull = false;
      const foundCategory = sortedCategories.find((cat) => {
        const fullClean = normalizeForComparison(cat);
        if (!fullClean) return false;
        const firstWord = fullClean.split(/[\s&/]+/)[0];
        const fullBoundaryRegex = new RegExp(`(^|\\s)${escapeRegex(fullClean)}(?=\\s|$)`, 'i');
        if (fullBoundaryRegex.test(rem) || fullBoundaryRegex.test(normalizeForComparison(rem))) {
          matchedFull = true;
          return true;
        }
        if (firstWord.length >= 3 && new RegExp(`\\b${escapeRegex(firstWord)}\\b`, 'i').test(rem)) {
          matchedFull = false;
          return true;
        }
        return false;
      });

      let matchedCat;
      if (foundCategory) {
        matchedCat = foundCategory;
        const fullClean = normalizeForComparison(foundCategory);
        const firstWord = fullClean.split(/[\s&/]+/)[0];
        if (matchedFull) {
          rem = rem
            .replace(new RegExp(`(^|\\s)${escapeRegex(String(foundCategory).trim())}(?=\\s|$)`, 'ig'), '$1')
            .replace(new RegExp(`(^|\\s)${escapeRegex(fullClean)}(?=\\s|$)`, 'ig'), '$1')
            .trim();
        } else if (firstWord) {
          rem = rem.replace(new RegExp(`\\b${escapeRegex(firstWord)}\\b`, 'i'), '').trim();
        }
      } else {
        matchedCat =
          resolvedType === 'income'
            ? activeMeta.incomeCategories[0] || ''
            : activeMeta.expenseCategories[0] || '';
      }

      return {
        matchedAccount: matchedAcct,
        matchedCategory: matchedCat,
        remaining: rem,
        accountMatched: Boolean(foundAccount),
        categoryMatched: Boolean(foundCategory)
      };
    };

    let parsed = matchShorthandMeta(meta);
    if (meta.fromCache && baseRemaining && (!parsed.accountMatched || !parsed.categoryMatched)) {
      const freshMeta = await fetchShortcutMetadata(supabase, cleanToken, { useCache: false });
      if (!freshMeta.error) {
        meta = freshMeta;
        parsed = matchShorthandMeta(meta);
      }
    }
    const { matchedAccount, matchedCategory, remaining } = parsed;
    const fallbackCurrency =
      meta?.raw?.wallet_currencies?.[matchedAccount] || meta?.raw?.currency || 'INR';

    return commitShortcutEntry(supabase, res, {
      token: cleanToken,
      amount: amountPick.value,
      account: matchedAccount,
      category: matchedCategory,
      type: resolvedType,
      note: remaining.replace(/\s+/g, ' ').trim(),
      idempotencyKey: scopedIdemKey,
      fallbackCurrency
    });
  }

  // Mode 3: Expose account and category dictionaries for Apple Shortcuts menu prompts.
  if (req.method === 'GET') {
    setSecurityHeaders(res, 'application/json; charset=utf-8');
    const meta = await fetchShortcutMetadata(supabase, cleanToken, { useCache: false });
    if (meta.error) return res.status(meta.status).json({ error: meta.error });

    const resolvedExpenses = meta.expenseCategories;
    const resolvedIncome = meta.incomeCategories;

    return res.status(200).json({
      ...(typeof meta.raw === 'object' && meta.raw !== null ? meta.raw : {}),
      types: ['Expense', 'Income'],
      Types: ['Expense', 'Income'],
      wallets: meta.accounts,
      Wallets: meta.accounts,
      categories: meta.categories,
      Categories: meta.categories,
      category: meta.categories,
      Category: meta.categories,
      Expense: resolvedExpenses,
      expense: resolvedExpenses,
      Income: resolvedIncome,
      income: resolvedIncome
    });
  }

  setSecurityHeaders(res, 'application/json; charset=utf-8');
  return res.status(405).json({ error: 'Method Not Allowed' });
}