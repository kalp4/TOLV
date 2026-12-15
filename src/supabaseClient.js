import { createClient } from '@supabase/supabase-js';

const rawUrl = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_SUPABASE_URL : undefined;
const rawAnonKey =
  typeof import.meta !== 'undefined'
    ? import.meta.env?.VITE_SUPABASE_ANON_KEY || import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY
    : undefined;
const supabaseUrl = typeof rawUrl === 'string' ? rawUrl.trim() : '';
const supabaseAnonKey = typeof rawAnonKey === 'string' ? rawAnonKey.trim() : '';

const SUPABASE_REQUEST_TIMEOUT_MS = 15000;

function fetchWithTimeout(input, init = {}) {
  if (typeof fetch !== 'function' || typeof AbortController === 'undefined') {
    return fetch(input, init);
  }
  const controller = new AbortController();
  const upstreamSignal = init?.signal;
  if (upstreamSignal?.aborted) {
    controller.abort(upstreamSignal.reason);
    return fetch(input, { ...init, signal: controller.signal });
  }

  const onUpstreamAbort = () => controller.abort(upstreamSignal?.reason);
  if (upstreamSignal && typeof upstreamSignal.addEventListener === 'function') {
    upstreamSignal.addEventListener('abort', onUpstreamAbort, { once: true });
  }

  const timer = setTimeout(() => {
    controller.abort(new DOMException('Supabase request timed out', 'TimeoutError'));
  }, SUPABASE_REQUEST_TIMEOUT_MS);

  return fetch(input, { ...init, signal: controller.signal }).finally(() => {
    clearTimeout(timer);
    if (upstreamSignal && typeof upstreamSignal.removeEventListener === 'function') {
      upstreamSignal.removeEventListener('abort', onUpstreamAbort);
    }
  });
}

export function createConfiguredSupabaseClient(rawSupabaseUrl = supabaseUrl, rawSupabaseAnonKey = supabaseAnonKey) {
  const url = typeof rawSupabaseUrl === 'string' ? rawSupabaseUrl.trim() : '';
  const anonKey = typeof rawSupabaseAnonKey === 'string' ? rawSupabaseAnonKey.trim() : '';

  const missing = [];
  if (!url) missing.push('VITE_SUPABASE_URL');
  if (!anonKey) missing.push('VITE_SUPABASE_ANON_KEY');
  if (missing.length > 0) {
    return {
      client: null,
      error: `Missing required Supabase configuration: ${missing.join(', ')}.`
    };
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { client: null, error: 'Invalid VITE_SUPABASE_URL: expected an http:// or https:// URL.' };
    }
  } catch {
    return { client: null, error: 'Invalid VITE_SUPABASE_URL: malformed URL.' };
  }

  try {
    const client = createClient(url, anonKey, {
      global: {
        fetch: fetchWithTimeout
      }
    });
    return { client, error: '' };
  } catch (err) {
    return { client: null, error: String(err?.message || 'Unable to initialize Supabase client.') };
  }
}

const initialClientState = createConfiguredSupabaseClient();
export const supabase = initialClientState.client;
export const supabaseConfigError = initialClientState.error;
export const isSupabaseConfigured = Boolean(initialClientState.client) && !initialClientState.error;
