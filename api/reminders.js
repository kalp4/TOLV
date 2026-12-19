import {
  buildTestPushPayload,
  isPushEndpointUrl,
  isValidBase64UrlKey,
  isValidTimeZone,
  normalizeTimeZone
} from '../src/reminders.js';
import {
  __resetReminderAdminCacheForTest,
  getSupabaseAdminClient,
  isGonePushError,
  isMissingReminderSchemaError,
  resolveReminderServerConfig,
  sendWebPushNotification,
  verifyUserJwt
} from './_remindersServer.js';

const MAX_BODY_BYTES = 16 * 1024;
const TEST_PUSH_WINDOW_MS = 60_000;
const TEST_PUSH_MAX_PER_WINDOW = 5;
const testPushBuckets = new Map();

export function __resetRemindersApiCachesForTest() {
  testPushBuckets.clear();
  __resetReminderAdminCacheForTest();
}

function setSecurityHeaders(res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function checkTestPushRateLimit(userId) {
  const now = Date.now();
  const entry = testPushBuckets.get(userId);
  if (!entry || now >= entry.resetAt) {
    if (testPushBuckets.size > 2000) {
      const firstKey = testPushBuckets.keys().next().value;
      if (firstKey !== undefined) testPushBuckets.delete(firstKey);
    }
    testPushBuckets.set(userId, { count: 1, resetAt: now + TEST_PUSH_WINDOW_MS });
    return true;
  }
  if (entry.count >= TEST_PUSH_MAX_PER_WINDOW) return false;
  entry.count += 1;
  return true;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body too large');
    this.statusCode = 413;
  }
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      const raw = JSON.stringify(req.body);
      if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) throw new PayloadTooLargeError();
      return req.body;
    }
    const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) throw new PayloadTooLargeError();
    if (!text.trim()) return {};
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return null;
    }
  }

  if (req.readableEnded || req.destroyed) return {};
  const declaredLen = Number(req.headers?.['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY_BYTES) {
    if (typeof req.resume === 'function') req.resume();
    throw new PayloadTooLargeError();
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      total += buf.byteLength;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        if (typeof req.resume === 'function') req.resume();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const text = chunks.length ? Buffer.concat(chunks, total).toString('utf8') : '';
      if (!text.trim()) return resolve({});
      try {
        const parsed = JSON.parse(text);
        return resolve(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {});
      } catch {
        return resolve(null);
      }
    });
    req.on('error', () => {
      if (!settled) {
        settled = true;
        resolve({});
      }
    });
  });
}

function getHeaderValue(headers, name) {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return String(Array.isArray(v) ? v[0] : v || '').trim();
    }
  }
  return '';
}

export default async function handler(req, res, { sendPush = sendWebPushNotification } = {}) {
  setSecurityHeaders(res);

  const method = String(req.method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method)) {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const config = resolveReminderServerConfig();
  const auth = await verifyUserJwt(
    config.clientSupabaseUrl,
    config.clientAnonKey,
    getHeaderValue(req.headers, 'authorization')
  );
  if (!auth.ok) {
    return res.status(auth.status).json({ error: auth.error });
  }

  const configured = config.hasSupabaseAdmin && config.hasVapid;

  if (!config.hasSupabaseAdmin) {
    if (method === 'GET') {
      return res.status(200).json({
        configured: false,
        schemaReady: true,
        vapidPublicKey: config.vapidPublicKey || null,
        enabled: false,
        timezone: 'UTC',
        deviceSubscribed: false,
        subscriptionCount: 0,
        lastSentLocalDate: null
      });
    }
    return res.status(503).json({
      error: 'Push reminder server is missing Supabase service key configuration.'
    });
  }

  const supabase = getSupabaseAdminClient(config.supabaseUrl, config.serviceKey);

  try {
    if (method === 'GET') {
      const endpointHeader = getHeaderValue(req.headers, 'x-push-endpoint');
      const [prefRes, subsRes] = await Promise.all([
        supabase
          .from('reminder_preferences')
          .select('enabled, timezone, last_sent_local_date')
          .eq('user_id', auth.userId)
          .maybeSingle(),
        supabase
          .from('push_subscriptions')
          .select('endpoint')
          .eq('user_id', auth.userId)
      ]);

      if (isMissingReminderSchemaError(prefRes.error) || isMissingReminderSchemaError(subsRes.error)) {
        return res.status(200).json({
          configured: false,
          schemaReady: false,
          vapidPublicKey: config.vapidPublicKey || null,
          enabled: false,
          timezone: 'UTC',
          deviceSubscribed: false,
          subscriptionCount: 0,
          lastSentLocalDate: null
        });
      }
      if (prefRes.error) throw prefRes.error;
      if (subsRes.error) throw subsRes.error;

      const subs = Array.isArray(subsRes.data) ? subsRes.data : [];
      const deviceSubscribed =
        Boolean(endpointHeader) && subs.some((row) => row?.endpoint === endpointHeader);

      return res.status(200).json({
        configured,
        schemaReady: true,
        vapidPublicKey: config.vapidPublicKey || null,
        enabled: Boolean(prefRes.data?.enabled),
        timezone: normalizeTimeZone(prefRes.data?.timezone, 'UTC'),
        deviceSubscribed,
        subscriptionCount: subs.length,
        lastSentLocalDate: prefRes.data?.last_sent_local_date || null
      });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        return res.status(413).json({ error: err.message });
      }
      throw err;
    }
    if (body === null) {
      return res.status(400).json({ error: 'Invalid JSON body' });
    }

    if (method === 'POST') {
      if (!config.hasVapid) {
        return res.status(503).json({
          error: 'Push notifications are not configured on the server yet (missing VAPID keys).'
        });
      }

      if (body.action === 'test') {
        if (!checkTestPushRateLimit(auth.userId)) {
          return res.status(429).json({ error: 'Too many test notifications. Please wait a minute.' });
        }
        const targetEndpoint = String(body.endpoint || '').trim();
        if (!isPushEndpointUrl(targetEndpoint)) {
          return res.status(400).json({ error: 'Invalid push subscription endpoint' });
        }
        const subRes = await supabase
          .from('push_subscriptions')
          .select('id, endpoint, p256dh, auth, timezone')
          .eq('user_id', auth.userId)
          .eq('endpoint', targetEndpoint)
          .maybeSingle();

        if (isMissingReminderSchemaError(subRes.error)) {
          return res.status(503).json({
            error: 'Reminder database tables are not set up yet. Run migration 011 in Supabase.',
            schemaReady: false
          });
        }
        if (subRes.error) throw subRes.error;
        if (!subRes.data) {
          return res.status(404).json({ error: 'This device is not subscribed to reminders yet.' });
        }

        const tz = normalizeTimeZone(body.timezone || subRes.data.timezone, 'UTC');
        try {
          await sendPush(subRes.data, buildTestPushPayload(tz), config, { ttl: 300 });
        } catch (err) {
          if (isGonePushError(err)) {
            await supabase
              .from('push_subscriptions')
              .delete()
              .eq('id', subRes.data.id)
              .eq('user_id', auth.userId);
            return res.status(410).json({ error: 'Push subscription expired. Re-enable reminders on this device.' });
          }
          console.error('[reminders] Test push failed:', err?.statusCode || '', err?.message || err);
          return res.status(502).json({ error: 'Failed to deliver test notification.' });
        }

        return res.status(200).json({ ok: true });
      }

      const sub = body.subscription;
      const endpoint = String(sub?.endpoint || '').trim();
      const p256dh = String(sub?.keys?.p256dh || '').trim();
      const authKey = String(sub?.keys?.auth || '').trim();

      if (!isPushEndpointUrl(endpoint)) {
        return res.status(400).json({ error: 'Invalid push subscription endpoint' });
      }
      if (!isValidBase64UrlKey(p256dh) || !isValidBase64UrlKey(authKey)) {
        return res.status(400).json({ error: 'Invalid push subscription keys' });
      }
      if (!isValidTimeZone(body.timezone)) {
        return res.status(400).json({ error: 'Invalid IANA timezone identifier' });
      }

      const timezone = body.timezone.trim();
      const userAgent = getHeaderValue(req.headers, 'user-agent').slice(0, 256);
      const nowIso = new Date().toISOString();

      const subUpsert = await supabase
        .from('push_subscriptions')
        .upsert(
          {
            user_id: auth.userId,
            endpoint,
            p256dh,
            auth: authKey,
            user_agent: userAgent,
            timezone,
            updated_at: nowIso
          },
          { onConflict: 'endpoint' }
        );

      if (isMissingReminderSchemaError(subUpsert.error)) {
        return res.status(503).json({
          error: 'Reminder database tables are not set up yet. Run migration 011 in Supabase.',
          schemaReady: false
        });
      }
      if (subUpsert.error) throw subUpsert.error;

      const prefUpsert = await supabase
        .from('reminder_preferences')
        .upsert(
          {
            user_id: auth.userId,
            enabled: true,
            timezone,
            updated_at: nowIso
          },
          { onConflict: 'user_id' }
        );

      if (isMissingReminderSchemaError(prefUpsert.error)) {
        return res.status(503).json({
          error: 'Reminder database tables are not set up yet. Run migration 011 in Supabase.',
          schemaReady: false
        });
      }
      if (prefUpsert.error) throw prefUpsert.error;

      return res.status(200).json({
        ok: true,
        enabled: true,
        timezone,
        deviceSubscribed: true
      });
    }

    if (method === 'PATCH') {
      const updates = { updated_at: new Date().toISOString() };
      let hasField = false;

      if (body.timezone !== undefined) {
        if (!isValidTimeZone(body.timezone)) {
          return res.status(400).json({ error: 'Invalid IANA timezone identifier' });
        }
        updates.timezone = body.timezone.trim();
        hasField = true;
      }

      if (body.enabled !== undefined) {
        if (typeof body.enabled !== 'boolean') {
          return res.status(400).json({ error: 'enabled must be a boolean' });
        }
        updates.enabled = body.enabled;
        hasField = true;
      }

      if (!hasField) {
        return res.status(400).json({ error: 'No valid fields to update' });
      }

      const patchRes = await supabase
        .from('reminder_preferences')
        .upsert(
          {
            user_id: auth.userId,
            ...updates
          },
          { onConflict: 'user_id' }
        )
        .select('enabled, timezone, last_sent_local_date')
        .maybeSingle();

      if (isMissingReminderSchemaError(patchRes.error)) {
        return res.status(503).json({
          error: 'Reminder database tables are not set up yet. Run migration 011 in Supabase.',
          schemaReady: false
        });
      }
      if (patchRes.error) throw patchRes.error;

      const endpoint = String(body.endpoint || '').trim();
      if (updates.timezone && isPushEndpointUrl(endpoint)) {
        await supabase
          .from('push_subscriptions')
          .update({ timezone: updates.timezone, updated_at: updates.updated_at })
          .eq('user_id', auth.userId)
          .eq('endpoint', endpoint);
      }

      return res.status(200).json({
        ok: true,
        enabled: Boolean(patchRes.data?.enabled ?? updates.enabled),
        timezone: normalizeTimeZone(patchRes.data?.timezone || updates.timezone, 'UTC'),
        lastSentLocalDate: patchRes.data?.last_sent_local_date || null
      });
    }

    if (method === 'DELETE') {
      const endpoint = String(body.endpoint || '').trim();
      const disable = Boolean(body.disable);

      if (endpoint && isPushEndpointUrl(endpoint)) {
        const delRes = await supabase
          .from('push_subscriptions')
          .delete()
          .eq('user_id', auth.userId)
          .eq('endpoint', endpoint);
        if (isMissingReminderSchemaError(delRes.error)) {
          return res.status(503).json({
            error: 'Reminder database tables are not set up yet. Run migration 011 in Supabase.',
            schemaReady: false
          });
        }
        if (delRes.error) throw delRes.error;
      }

      if (disable) {
        const disableRes = await supabase
          .from('reminder_preferences')
          .upsert(
            {
              user_id: auth.userId,
              enabled: false,
              updated_at: new Date().toISOString()
            },
            { onConflict: 'user_id' }
          );
        if (isMissingReminderSchemaError(disableRes.error)) {
          return res.status(503).json({
            error: 'Reminder database tables are not set up yet. Run migration 011 in Supabase.',
            schemaReady: false
          });
        }
        if (disableRes.error) throw disableRes.error;
      }

      return res.status(200).json({ ok: true, enabled: disable ? false : undefined });
    }

    return res.status(405).json({ error: 'Method Not Allowed' });
  } catch (err) {
    console.error('[reminders] Handler error:', err?.message || err);
    return res.status(500).json({ error: 'Reminder request failed' });
  }
}
