import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getLocalDateParts,
  getLocalTimeAsUtc,
  getReminderCutoffUtc,
  hasExpenseSinceCutoff,
  isInReminderWindow,
  isPushEndpointUrl,
  isValidBase64UrlKey,
  isValidTimeZone,
  urlBase64ToUint8Array,
  wasSentRecently
} from '../src/reminders.js';
import { dispatchDueReminders, POST as dispatchPost } from '../api/reminder-dispatch.js';
import remindersHandler, { __resetRemindersApiCachesForTest } from '../api/reminders.js';

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    send(b) {
      this.body = b;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    }
  };
}

function createFakeSupabase({
  prefs = [],
  subs = [],
  schemaError = null,
  claimHandler = null,
  releaseHandler = null
} = {}) {
  const deletedSubs = [];
  const rpcCalls = [];
  const upserts = [];
  const updates = [];

  return {
    deletedSubs,
    rpcCalls,
    upserts,
    updates,
    from(table) {
      const filters = {};
      let selectCols = '*';
      let op = 'select';
      let payload = null;
      let rangeArgs = null;

      const execute = async () => {
        if (schemaError) return { data: null, error: schemaError };

        if (table === 'reminder_preferences') {
          if (op === 'select') {
            let rows = prefs.filter((row) =>
              Object.entries(filters).every(([k, v]) => row[k] === v)
            );
            if (rangeArgs) {
              rows = rows.slice(rangeArgs[0], rangeArgs[1] + 1);
            }
            return { data: rows, error: null };
          }
          if (op === 'upsert') {
            upserts.push({ table, payload });
            const idx = prefs.findIndex((r) => r.user_id === payload.user_id);
            const next = idx >= 0 ? { ...prefs[idx], ...payload } : { ...payload };
            if (idx >= 0) prefs[idx] = next;
            else prefs.push(next);
            return { data: next, error: null };
          }
        }

        if (table === 'push_subscriptions') {
          if (op === 'select') {
            const rows = subs.filter((row) =>
              Object.entries(filters).every(([k, v]) => row[k] === v)
            );
            return { data: rows, error: null };
          }
          if (op === 'upsert') {
            upserts.push({ table, payload });
            const idx = subs.findIndex((r) => r.endpoint === payload.endpoint);
            const next =
              idx >= 0
                ? { ...subs[idx], ...payload }
                : { id: `sub-${subs.length + 1}`, ...payload };
            if (idx >= 0) subs[idx] = next;
            else subs.push(next);
            return { data: next, error: null };
          }
          if (op === 'update') {
            updates.push({ table, payload, filters: { ...filters } });
            for (const row of subs) {
              if (Object.entries(filters).every(([k, v]) => row[k] === v)) {
                Object.assign(row, payload);
              }
            }
            return { data: null, error: null };
          }
          if (op === 'delete') {
            const remaining = [];
            for (const row of subs) {
              const matches = Object.entries(filters).every(([k, v]) => row[k] === v);
              if (matches) deletedSubs.push(row);
              else remaining.push(row);
            }
            subs.length = 0;
            subs.push(...remaining);
            return { data: null, error: null };
          }
        }

        return { data: null, error: new Error(`Unexpected query: ${table} ${op} ${selectCols}`) };
      };

      const builder = {
        select(cols) {
          selectCols = cols;
          return builder;
        },
        upsert(row) {
          op = 'upsert';
          payload = row;
          return builder;
        },
        update(row) {
          op = 'update';
          payload = row;
          return builder;
        },
        delete() {
          op = 'delete';
          return builder;
        },
        eq(k, v) {
          filters[k] = v;
          return builder;
        },
        order() {
          return builder;
        },
        range(fromIdx, toIdx) {
          rangeArgs = [fromIdx, toIdx];
          return execute();
        },
        async maybeSingle() {
          const res = await execute();
          if (res.error) return res;
          const data = Array.isArray(res.data) ? res.data[0] || null : res.data || null;
          return { data, error: null };
        },
        then(resolve, reject) {
          return execute().then(resolve, reject);
        }
      };
      return builder;
    },
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      if (name === 'claim_daily_expense_reminder') {
        if (claimHandler) return claimHandler(args);
        return {
          data: { claimed: true, prev_local_date: null, prev_sent_at: null },
          error: null
        };
      }
      if (name === 'release_daily_expense_reminder_claim') {
        if (releaseHandler) return releaseHandler(args);
        return { data: true, error: null };
      }
      return { data: null, error: new Error(`Unexpected RPC: ${name}`) };
    }
  };
}

test('timezone validation, h23 midnight handling, and exact local-to-UTC conversion across DST and fractional offsets', () => {
  assert.equal(isValidTimeZone('America/New_York'), true);
  assert.equal(isValidTimeZone('Asia/Kathmandu'), true);
  assert.equal(isValidTimeZone('Pacific/Chatham'), true);
  assert.equal(isValidTimeZone('Not/A_Zone'), false);
  assert.equal(isValidTimeZone(''), false);

  // Midnight must always be hour 0, never 24
  const nyMidnight = getLocalDateParts(new Date('2026-12-19T05:00:00.000Z'), 'America/New_York');
  assert.equal(nyMidnight.dateStr, '2026-12-19');
  assert.equal(nyMidnight.hour, 0);
  assert.equal(nyMidnight.minute, 0);
  assert.equal(nyMidnight.minutesOfDay, 0);

  // Winter EST (UTC-5): 20:00 local == 01:00 UTC next day
  assert.equal(
    getLocalTimeAsUtc('2026-12-19', 20, 0, 'America/New_York').toISOString(),
    '2026-12-20T01:00:00.000Z'
  );
  // DST spring-forward day (2026-03-08, EDT UTC-4 by evening): 20:00 local == 00:00 UTC next day
  assert.equal(
    getLocalTimeAsUtc('2026-03-08', 20, 0, 'America/New_York').toISOString(),
    '2026-03-09T00:00:00.000Z'
  );
  // DST fall-back day (2026-11-01, EST UTC-5 by evening): 20:00 local == 01:00 UTC next day
  assert.equal(
    getLocalTimeAsUtc('2026-11-01', 20, 0, 'America/New_York').toISOString(),
    '2026-11-02T01:00:00.000Z'
  );
  // London BST summer (UTC+1): 20:00 local == 19:00 UTC
  assert.equal(
    getLocalTimeAsUtc('2026-07-10', 20, 0, 'Europe/London').toISOString(),
    '2026-07-10T19:00:00.000Z'
  );
  // India IST (+5:30): 20:00 local == 14:30 UTC
  assert.equal(
    getLocalTimeAsUtc('2026-12-19', 20, 0, 'Asia/Kolkata').toISOString(),
    '2026-12-19T14:30:00.000Z'
  );
  // Nepal (+5:45): 20:00 local == 14:15 UTC
  assert.equal(
    getLocalTimeAsUtc('2026-12-19', 20, 0, 'Asia/Kathmandu').toISOString(),
    '2026-12-19T14:15:00.000Z'
  );
  // Chatham Islands daylight time (+13:45): 20:00 local == 06:15 UTC
  assert.equal(
    getLocalTimeAsUtc('2026-12-19', 20, 0, 'Pacific/Chatham').toISOString(),
    '2026-12-19T06:15:00.000Z'
  );
  // Newfoundland (-3:30): 20:00 local == 23:30 UTC
  assert.equal(
    getLocalTimeAsUtc('2026-12-19', 20, 0, 'America/St_Johns').toISOString(),
    '2026-12-19T23:30:00.000Z'
  );
});

test('reminder window triggers strictly between 21:30 and 22:29 local across timezones', () => {
  // 02:29 UTC == 21:29 EST in NY (too early)
  assert.equal(isInReminderWindow(new Date('2026-12-20T02:29:59.000Z'), 'America/New_York'), false);
  // 02:30 UTC == 21:30 EST in NY (in window)
  assert.equal(isInReminderWindow(new Date('2026-12-20T02:30:00.000Z'), 'America/New_York'), true);
  // 03:29 UTC == 22:29 EST in NY (still in window)
  assert.equal(isInReminderWindow(new Date('2026-12-20T03:29:00.000Z'), 'America/New_York'), true);
  // 03:30 UTC == 22:30 EST in NY (past window)
  assert.equal(isInReminderWindow(new Date('2026-12-20T03:30:00.000Z'), 'America/New_York'), false);

  // At 02:30 UTC, Tokyo (11:30 JST) and London (02:30 GMT) and India (08:00 IST) are NOT in window
  assert.equal(isInReminderWindow(new Date('2026-12-20T02:30:00.000Z'), 'Asia/Tokyo'), false);
  assert.equal(isInReminderWindow(new Date('2026-12-20T02:30:00.000Z'), 'Europe/London'), false);
  assert.equal(isInReminderWindow(new Date('2026-12-20T02:30:00.000Z'), 'Asia/Kolkata'), false);

  // Summer EDT (UTC-4): 21:30 local is 01:30 UTC
  assert.equal(isInReminderWindow(new Date('2026-07-10T01:30:00.000Z'), 'America/New_York'), true);
  assert.equal(isInReminderWindow(new Date('2026-07-10T02:30:00.000Z'), 'America/New_York'), false);
  // Kathmandu (+5:45): 21:30 local is 15:45 UTC
  assert.equal(isInReminderWindow(new Date('2026-12-19T15:45:00.000Z'), 'Asia/Kathmandu'), true);
});

test('hasExpenseSinceCutoff skips only when an expense was logged at or after 8 PM local today', () => {
  const nowNy = new Date('2026-12-20T02:32:00.000Z'); // 2026-12-19 21:32 EST
  const cutoff = getReminderCutoffUtc(nowNy, 'America/New_York');
  assert.equal(cutoff.toISOString(), '2026-12-20T01:00:00.000Z');

  // No expenses today -> should remind
  assert.equal(hasExpenseSinceCutoff([], nowNy, 'America/New_York'), false);
  // Expense at 19:59:59 EST -> should still remind
  assert.equal(
    hasExpenseSinceCutoff(
      [{ type: 'expense', created_at: '2026-12-20T00:59:59.000Z' }],
      nowNy,
      'America/New_York'
    ),
    false
  );
  // Income or transfer at 20:30 EST -> should still remind (not an expense)
  assert.equal(
    hasExpenseSinceCutoff(
      [
        { type: 'income', created_at: '2026-12-20T01:30:00.000Z' },
        { type: 'transfer', created_at: '2026-12-20T02:00:00.000Z' }
      ],
      nowNy,
      'America/New_York'
    ),
    false
  );
  // Future-dated expense -> ignored
  assert.equal(
    hasExpenseSinceCutoff(
      [{ type: 'expense', created_at: '2026-12-25T02:00:00.000Z' }],
      nowNy,
      'America/New_York'
    ),
    false
  );
  // Expense exactly at 20:00:00 EST -> skip reminder
  assert.equal(
    hasExpenseSinceCutoff(
      [{ type: 'expense', created_at: '2026-12-20T01:00:00.000Z' }],
      nowNy,
      'America/New_York'
    ),
    true
  );
  // Expense at 21:10 EST -> skip reminder
  assert.equal(
    hasExpenseSinceCutoff(
      [{ type: 'expense', created_at: '2026-12-20T02:10:00.000Z' }],
      nowNy,
      'America/New_York'
    ),
    true
  );
  assert.equal(wasSentRecently('2026-12-19T12:00:00.000Z', nowNy), true);
  assert.equal(wasSentRecently('2026-12-19T02:32:00.000Z', nowNy), false);
});

test('endpoint/key validation helpers and VAPID base64url decoder work strictly', () => {
  assert.equal(isPushEndpointUrl('https://fcm.googleapis.com/fcm/send/abc'), true);
  assert.equal(isPushEndpointUrl('http://insecure.example.com/push'), false);
  assert.equal(isPushEndpointUrl('javascript:alert(1)'), false);
  assert.equal(isValidBase64UrlKey('BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFg'), true);
  assert.equal(isValidBase64UrlKey('short'), false);
  assert.equal(isValidBase64UrlKey('bad key with spaces'), false);
  const decoded = urlBase64ToUint8Array('AQIDBA');
  assert.deepEqual(Array.from(decoded), [1, 2, 3, 4]);
});

test('dispatchDueReminders handles multi-timezone filtering, 8 PM cutoff claims, 410 cleanup, transient claim release, stale runs, and missing schema', async () => {
  const now = new Date('2026-12-20T02:33:00.000Z'); // 2026-12-19 21:33 EST
  const prefs = [
    { user_id: 'u-ny-send', enabled: true, timezone: 'America/New_York', last_sent_local_date: null, last_sent_at: null },
    { user_id: 'u-ny-logged', enabled: true, timezone: 'America/New_York', last_sent_local_date: null, last_sent_at: null },
    { user_id: 'u-ny-already', enabled: true, timezone: 'America/New_York', last_sent_local_date: '2026-12-19', last_sent_at: '2026-12-20T02:30:00.000Z' },
    { user_id: 'u-ny-transient', enabled: true, timezone: 'America/New_York', last_sent_local_date: null, last_sent_at: null },
    { user_id: 'u-ny-partial', enabled: true, timezone: 'America/New_York', last_sent_local_date: null, last_sent_at: null },
    { user_id: 'u-in-wait', enabled: true, timezone: 'Asia/Kolkata', last_sent_local_date: null, last_sent_at: null }
  ];
  const subs = [
    { id: 's1', user_id: 'u-ny-send', endpoint: 'https://push.local/s1', p256dh: 'p1', auth: 'a1' },
    { id: 's2-gone', user_id: 'u-ny-send', endpoint: 'https://push.local/s2', p256dh: 'p2', auth: 'a2' },
    { id: 's3', user_id: 'u-ny-logged', endpoint: 'https://push.local/s3', p256dh: 'p3', auth: 'a3' },
    { id: 's4-fail', user_id: 'u-ny-transient', endpoint: 'https://push.local/s4', p256dh: 'p4', auth: 'a4' },
    { id: 's5-ok', user_id: 'u-ny-partial', endpoint: 'https://push.local/s5', p256dh: 'p5', auth: 'a5' },
    { id: 's6-fail', user_id: 'u-ny-partial', endpoint: 'https://push.local/s6', p256dh: 'p6', auth: 'a6' },
    { id: 's7', user_id: 'u-in-wait', endpoint: 'https://push.local/s7', p256dh: 'p7', auth: 'a7' }
  ];

  const supabase = createFakeSupabase({
    prefs,
    subs,
    claimHandler: async (args) => {
      if (args.p_user_id === 'u-ny-logged') {
        return { data: { claimed: false, reason: 'expense_logged_after_cutoff' }, error: null };
      }
      assert.equal(args.p_local_date, '2026-12-19');
      assert.equal(args.p_cutoff_utc, '2026-12-20T01:00:00.000Z');
      return { data: { claimed: true, prev_local_date: '2026-12-18', prev_sent_at: '2026-12-19T02:30:00.000Z' }, error: null };
    }
  });

  const sentTo = [];
  const summary = await dispatchDueReminders({
    now,
    scheduledAt: new Date('2026-12-20T02:30:00.000Z'),
    supabase,
    config: {},
    sendPush: async (sub, payload) => {
      if (sub.id === 's2-gone') {
        const err = new Error('Gone');
        err.statusCode = 410;
        throw err;
      }
      if (sub.id === 's4-fail' || sub.id === 's6-fail') {
        const err = new Error('Temporary 503');
        err.statusCode = 503;
        throw err;
      }
      sentTo.push({ id: sub.id, payload });
    }
  });

  assert.equal(summary.checked, 6);
  assert.equal(summary.inWindow, 5);
  assert.equal(summary.claimed, 3);
  assert.equal(summary.sent, 2);
  assert.equal(summary.removedGone, 1);
  assert.equal(summary.releasedClaims, 1);
  assert.deepEqual(sentTo.map((x) => x.id), ['s1', 's5-ok']);
  assert.equal(sentTo[0].payload.url, '/?quickAdd=true&type=expense');
  assert.deepEqual(supabase.deletedSubs.map((s) => s.id), ['s2-gone']);
  // Only u-ny-transient (where ALL pushes failed transiently) should release its claim
  const releases = supabase.rpcCalls.filter((c) => c.name === 'release_daily_expense_reminder_claim');
  assert.equal(releases.length, 1);
  assert.equal(releases[0].args.p_user_id, 'u-ny-transient');
  assert.equal(releases[0].args.p_prev_local_date, '2026-12-18');

  // Stale occurrence guard
  const stale = await dispatchDueReminders({
    now,
    scheduledAt: new Date(now.getTime() - 60 * 60_000),
    supabase,
    config: {},
    sendPush: async () => {
      throw new Error('must not run');
    }
  });
  assert.equal(stale.skippedStale, true);

  // Missing schema degrades cleanly without throwing
  const missingDb = createFakeSupabase({
    schemaError: { code: 'PGRST205', message: 'Could not find the table public.reminder_preferences' }
  });
  const missingSummary = await dispatchDueReminders({ now, scheduledAt: now, supabase: missingDb, config: {} });
  assert.equal(missingSummary.skippedReason, 'schema_missing');

  // handleSchedule wrapper rejects non-CloudEvent requests
  const badRes = await dispatchPost(new Request('https://tolv.vercel.app/api/reminder-dispatch', { method: 'POST' }));
  assert.equal(badRes.status, 400);
});

test('api/reminders authenticates JWT, validates payloads, handles GET/POST/test/PATCH/DELETE, and degrades on missing schema', async () => {
  const savedEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  try {
    process.env.VITE_SUPABASE_URL = 'http://mock-reminders.supabase.local';
    process.env.VITE_SUPABASE_ANON_KEY = 'mock-anon';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role';
    process.env.VAPID_PUBLIC_KEY = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFg';
    process.env.VAPID_PRIVATE_KEY = 'private-mock-key-123456';
    __resetRemindersApiCachesForTest();

    const dbState = {
      prefs: [],
      subs: []
    };

    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      const headers =
        init?.headers instanceof Headers
          ? Object.fromEntries(init.headers.entries())
          : init?.headers || {};

      if (url === 'http://mock-reminders.supabase.local/auth/v1/user') {
        if ((headers.authorization || headers.Authorization) === 'Bearer good-jwt') {
          return new Response(JSON.stringify({ id: 'user-1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({ error: 'Invalid' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      if (url.includes('/rest/v1/reminder_preferences')) {
        const method = String(init?.method || 'GET').toUpperCase();
        if (method === 'GET') {
          return new Response(JSON.stringify(dbState.prefs), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        const body = JSON.parse(init?.body || '{}');
        const idx = dbState.prefs.findIndex((p) => p.user_id === body.user_id);
        const next = idx >= 0 ? { ...dbState.prefs[idx], ...body } : { ...body };
        if (idx >= 0) dbState.prefs[idx] = next;
        else dbState.prefs.push(next);
        const accept = String(headers.accept || headers.Accept || '');
        const resBody = accept.includes('application/vnd.pgrst.object+json') ? next : [next];
        return new Response(JSON.stringify(resBody), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      if (url.includes('/rest/v1/push_subscriptions')) {
        const method = String(init?.method || 'GET').toUpperCase();
        const parsed = new URL(url);
        const epFilter = parsed.searchParams.get('endpoint');
        const uidFilter = parsed.searchParams.get('user_id');

        if (method === 'GET') {
          const rows = dbState.subs.filter(
            (s) =>
              (!epFilter || `eq.${s.endpoint}` === epFilter) &&
              (!uidFilter || `eq.${s.user_id}` === uidFilter)
          );
          const accept = String(headers.accept || headers.Accept || '');
          const resBody = accept.includes('application/vnd.pgrst.object+json')
            ? rows[0] || null
            : rows;
          return new Response(JSON.stringify(resBody), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (method === 'POST') {
          const body = JSON.parse(init?.body || '{}');
          const idx = dbState.subs.findIndex((s) => s.endpoint === body.endpoint);
          const next =
            idx >= 0 ? { ...dbState.subs[idx], ...body } : { id: `sub-${dbState.subs.length + 1}`, ...body };
          if (idx >= 0) dbState.subs[idx] = next;
          else dbState.subs.push(next);
          return new Response(JSON.stringify([next]), {
            status: 201,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (method === 'PATCH') {
          const body = JSON.parse(init?.body || '{}');
          for (const s of dbState.subs) {
            if (
              (!epFilter || `eq.${s.endpoint}` === epFilter) &&
              (!uidFilter || `eq.${s.user_id}` === uidFilter)
            ) {
              Object.assign(s, body);
            }
          }
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (method === 'DELETE') {
          dbState.subs = dbState.subs.filter(
            (s) =>
              !(
                (!epFilter || `eq.${s.endpoint}` === epFilter) &&
                (!uidFilter || `eq.${s.user_id}` === uidFilter)
              )
          );
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
      }

      return new Response('{}', { status: 404 });
    };

    // Unauthenticated
    const rUnauth = makeRes();
    await remindersHandler({ method: 'GET', headers: {} }, rUnauth);
    assert.equal(rUnauth.statusCode, 401);

    // Unsupported method
    const rMethod = makeRes();
    await remindersHandler({ method: 'PUT', headers: { authorization: 'Bearer good-jwt' } }, rMethod);
    assert.equal(rMethod.statusCode, 405);

    // Bad timezone on POST
    const rBadTz = makeRes();
    await remindersHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer good-jwt' },
        body: {
          subscription: {
            endpoint: 'https://fcm.googleapis.com/fcm/send/dev-1',
            keys: {
              p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFg',
              auth: 'abcdefghijk12345'
            }
          },
          timezone: 'Invalid/Zone'
        }
      },
      rBadTz
    );
    assert.equal(rBadTz.statusCode, 400);

    // Valid POST subscribe
    const endpoint = 'https://fcm.googleapis.com/fcm/send/dev-1';
    const rSub = makeRes();
    await remindersHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer good-jwt', 'user-agent': 'UnitTest/1.0' },
        body: {
          subscription: {
            endpoint,
            keys: {
              p256dh: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFg',
              auth: 'abcdefghijk12345'
            }
          },
          timezone: 'America/New_York'
        }
      },
      rSub
    );
    assert.equal(rSub.statusCode, 200);
    assert.equal(rSub.body.enabled, true);
    assert.equal(rSub.body.timezone, 'America/New_York');

    // GET detects subscribed device via X-Push-Endpoint header
    const rGet = makeRes();
    await remindersHandler(
      { method: 'GET', headers: { authorization: 'Bearer good-jwt', 'x-push-endpoint': endpoint } },
      rGet
    );
    assert.equal(rGet.statusCode, 200);
    assert.equal(rGet.body.configured, true);
    assert.equal(rGet.body.deviceSubscribed, true);
    assert.equal(rGet.body.subscriptionCount, 1);

    // Test push succeeds for owned endpoint and rejects unowned endpoint
    let testPayload = null;
    const rTestOk = makeRes();
    await remindersHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer good-jwt' },
        body: { action: 'test', endpoint, timezone: 'America/New_York' }
      },
      rTestOk,
      {
        sendPush: async (_sub, payload) => {
          testPayload = payload;
        }
      }
    );
    assert.equal(rTestOk.statusCode, 200);
    assert.match(testPayload.body, /America\/New_York/);

    const rTestOther = makeRes();
    await remindersHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer good-jwt' },
        body: { action: 'test', endpoint: 'https://fcm.googleapis.com/fcm/send/other-user' }
      },
      rTestOther,
      { sendPush: async () => {} }
    );
    assert.equal(rTestOther.statusCode, 404);

    // PATCH updates timezone on travel
    const rPatch = makeRes();
    await remindersHandler(
      {
        method: 'PATCH',
        headers: { authorization: 'Bearer good-jwt' },
        body: { timezone: 'Europe/London', endpoint }
      },
      rPatch
    );
    assert.equal(rPatch.statusCode, 200);
    assert.equal(rPatch.body.timezone, 'Europe/London');

    // DELETE unsubscribes and disables
    const rDel = makeRes();
    await remindersHandler(
      {
        method: 'DELETE',
        headers: { authorization: 'Bearer good-jwt' },
        body: { endpoint, disable: true }
      },
      rDel
    );
    assert.equal(rDel.statusCode, 200);
    assert.equal(dbState.subs.length, 0);
    assert.equal(dbState.prefs[0].enabled, false);
  } finally {
    process.env = savedEnv;
    globalThis.fetch = originalFetch;
    __resetRemindersApiCachesForTest();
  }
});
