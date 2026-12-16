import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

let cachedSupabase = null;
let cachedSupabaseConfig = '';

function sanitizeEnvValue(raw) {
  return String(raw || '')
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
    .trim();
}

function getSupabaseClient(supabaseUrl, supabaseKey) {
  const configKey = `${supabaseUrl}::${supabaseKey}`;
  if (!cachedSupabase || cachedSupabaseConfig !== configKey) {
    const isOpaqueApiKey =
      supabaseKey.startsWith('sb_secret_') || supabaseKey.startsWith('sb_publishable_');
    cachedSupabase = createClient(supabaseUrl, supabaseKey, {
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
                if (headers.get('authorization') === `Bearer ${supabaseKey}`) {
                  headers.delete('authorization');
                }
                return fetch(input, { ...init, headers });
              }
            }
          }
        : {})
    });
    cachedSupabaseConfig = configKey;
  }
  return cachedSupabase;
}

function timingSafeBearerMatch(authHeader, expectedSecret) {
  const actualBuf = Buffer.from(String(authHeader || ''), 'utf8');
  const expectedBuf = Buffer.from(`Bearer ${expectedSecret}`, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  const cronSecret = process.env.CRON_SECRET;
  if (isProd && !cronSecret) {
    return res.status(500).json({ error: 'Missing CRON_SECRET configuration' });
  }
  if (cronSecret && !timingSafeBearerMatch(req.headers.authorization, cronSecret)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const supabaseUrl = sanitizeEnvValue(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
  const supabaseKey = sanitizeEnvValue(
    process.env.VITE_SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_SECRET_KEY
  );
  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: 'Missing Supabase environment configuration' });
  }

  try {
    const supabase = getSupabaseClient(supabaseUrl, supabaseKey);
    const { data, error } = await supabase.rpc('keep_alive_ping');
    if (error) {
      console.error('[keepalive] RPC failed:', error.message);
      return res.status(500).json({ error: 'Keep-alive ping failed' });
    }

    if (req.method === 'HEAD') return res.status(200).send('');
    return res.status(200).json(data);
  } catch (err) {
    console.error('[keepalive] Handler error:', err?.message || err);
    return res.status(500).json({ error: 'Keep-alive ping failed' });
  }
}