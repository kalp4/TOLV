import { createClient } from '@supabase/supabase-js';
import { sendNotification } from 'web-push';

const DEFAULT_VAPID_SUBJECT = 'mailto:kalppatel132008@gmail.com';
const DEFAULT_PUSH_TIMEOUT_MS = 8000;
const FORBIDDEN_URL_CHARS = /[\s\u200B-\u200D\uFEFF]+/g;

let cachedAdminClient = null;
let cachedAdminConfigKey = '';

export function sanitizeEnvValue(raw) {
  return String(raw || '')
    .replace(FORBIDDEN_URL_CHARS, '')
    .replace(/^(['"`])([\s\S]*)\1$/, '$2')
    .replace(FORBIDDEN_URL_CHARS, '');
}

export function resolveReminderServerConfig(env = process.env) {
  const rawSupabaseUrl = sanitizeEnvValue(env.SUPABASE_URL);
  const rawViteUrl = sanitizeEnvValue(env.VITE_SUPABASE_URL);
  const supabaseUrl = rawSupabaseUrl || rawViteUrl;
  const serviceKey = sanitizeEnvValue(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY);
  const clientSupabaseUrl = rawViteUrl || rawSupabaseUrl;
  const clientAnonKey = sanitizeEnvValue(
    env.VITE_SUPABASE_ANON_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY
  );

  const vapidPublicKey = sanitizeEnvValue(env.VAPID_PUBLIC_KEY || env.VITE_VAPID_PUBLIC_KEY);
  const vapidPrivateKey = sanitizeEnvValue(env.VAPID_PRIVATE_KEY);
  const rawSubject = String(env.VAPID_SUBJECT || '').trim();
  const vapidSubject = rawSubject || DEFAULT_VAPID_SUBJECT;

  return {
    supabaseUrl,
    serviceKey,
    clientSupabaseUrl,
    clientAnonKey,
    vapidPublicKey,
    vapidPrivateKey,
    vapidSubject,
    hasSupabaseAdmin: Boolean(supabaseUrl && serviceKey),
    hasVapid: Boolean(vapidPublicKey && vapidPrivateKey && vapidSubject)
  };
}

export function buildSupabaseAdminClient(supabaseUrl, serviceKey) {
  const isOpaqueApiKey =
    serviceKey.startsWith('sb_secret_') || serviceKey.startsWith('sb_publishable_');
  return createClient(supabaseUrl, serviceKey, {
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
              if (!headers.has('apikey')) headers.set('apikey', serviceKey);
              if (headers.get('authorization') === `Bearer ${serviceKey}`) {
                headers.delete('authorization');
              }
              return fetch(input, { ...init, headers });
            }
          }
        }
      : {})
  });
}

export function getSupabaseAdminClient(supabaseUrl, serviceKey) {
  const configKey = `${supabaseUrl}::${serviceKey}`;
  if (!cachedAdminClient || cachedAdminConfigKey !== configKey) {
    cachedAdminClient = buildSupabaseAdminClient(supabaseUrl, serviceKey);
    cachedAdminConfigKey = configKey;
  }
  return cachedAdminClient;
}

export function __resetReminderAdminCacheForTest() {
  cachedAdminClient = null;
  cachedAdminConfigKey = '';
}

export async function verifyUserJwt(authUrl, anonKey, authHeader) {
  const rawAuth = String(Array.isArray(authHeader) ? authHeader[0] : authHeader || '').trim();
  const match = rawAuth.match(/^Bearer\s+(\S+)$/i);
  if (!match) return { ok: false, status: 401, error: 'Unauthorized' };
  const userJwt = match[1];
  if (!authUrl || !anonKey) {
    return { ok: false, status: 500, error: 'Missing Supabase auth configuration' };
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

export function isMissingReminderSchemaError(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    /does not exist|could not find the table|could not find the function/i.test(msg)
  );
}

export async function sendWebPushNotification(
  subscriptionRow,
  payload,
  config,
  { ttl = 3600, timeout = DEFAULT_PUSH_TIMEOUT_MS } = {}
) {
  const pushSubscription = {
    endpoint: subscriptionRow.endpoint,
    keys: {
      p256dh: subscriptionRow.p256dh,
      auth: subscriptionRow.auth
    }
  };
  return sendNotification(pushSubscription, JSON.stringify(payload), {
    TTL: ttl,
    timeout,
    urgency: 'normal',
    vapidDetails: {
      subject: config.vapidSubject,
      publicKey: config.vapidPublicKey,
      privateKey: config.vapidPrivateKey
    }
  });
}

export function isGonePushError(error) {
  const status = Number(error?.statusCode);
  return status === 404 || status === 410;
}