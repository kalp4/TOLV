import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import shortcutHandler, { __resetShortcutCachesForTest } from '../api/shortcut.js';
import keepaliveHandler from '../api/keepalive.js';

function withMockFetch(fn, metaOverride = null, rpcOverride = null) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (url.includes('mock-upstash.local')) {
      if (typeof rpcOverride === 'function') {
        const custom = await rpcOverride(url, init, calls);
        if (custom) return custom;
      }
      return new Response(JSON.stringify([{ result: 1 }, { result: 60000 }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (!url.includes('mock-test.supabase.local')) {
      return originalFetch(input, init);
    }
    let body = {};
    try { body = JSON.parse(init?.body || '{}'); } catch {}
    const headers = init?.headers instanceof Headers
      ? Object.fromEntries(init.headers.entries())
      : (init?.headers || {});
    calls.push({ url, body, headers });

    if (url.endsWith('/rpc/shortcut_get_meta')) {
      const metaPayload =
        typeof metaOverride === 'function'
          ? metaOverride(body, calls)
          : metaOverride || {
              wallets: ['UPI', 'Cash', 'HDFC Bank'],
              categories: ['Food & Drinks', 'Groceries', 'Transport', 'Income & Allowance']
            };
      return new Response(
        JSON.stringify(metaPayload),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/rpc/shortcut_quick_log')) {
      if (typeof rpcOverride === 'function') {
        const custom = await rpcOverride(url, { body, headers }, calls);
        if (custom) return custom;
      }
      return new Response(
        JSON.stringify({
          amount: body.p_amount,
          wallet_name: body.p_wallet_name,
          category_name: body.p_category_name,
          type: body.p_type,
          currency: '₹',
          new_balance: 2500
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/rpc/keep_alive_ping')) {
      if (typeof rpcOverride === 'function') {
        const custom = await rpcOverride(url, { body, headers }, calls);
        if (custom) return custom;
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };

  return fn(calls).finally(() => {
    globalThis.fetch = originalFetch;
  });
}

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    send(b) { this.body = b; return this; },
    json(b) { this.body = b; return this; }
  };
  return res;
}

function makeStreamReq(method, chunks, { headers = {}, query = {} } = {}) {
  const stream = new Readable({
    read() {}
  });
  stream.method = method;
  stream.headers = headers;
  stream.query = query;
  queueMicrotask(() => {
    for (const c of chunks) stream.push(c);
    stream.push(null);
  });
  return stream;
}

test('api/shortcut rejects oversized payloads, malformed numbers, arrays, and fixes split UTF-8 + shorthand +', async () => {
  process.env.VITE_SUPABASE_URL = 'http://mock-test.supabase.local';
  process.env.VITE_SUPABASE_ANON_KEY = 'mock-anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';
  process.env.SHORTCUT_RATE_LIMIT_MAX = '0';
  __resetShortcutCachesForTest();

  await withMockFetch(async (calls) => {
    // 1. Shorthand "cash +500" must resolve to income
    const rPlus = makeRes();
    await shortcutHandler(
      { method: 'GET', headers: {}, query: { token: 't1', q: 'cash +500' }, readableEnded: true },
      rPlus
    );
    assert.equal(rPlus.statusCode, 200);
    assert.equal(calls.at(-1).body.p_type, 'income');
    assert.equal(calls.at(-1).body.p_wallet_name, 'Cash');
    assert.equal(rPlus.headers['cache-control'], 'no-store, private');

    // 2. JSON array [999, "UPI"] must be rejected with 400
    const rArr = makeRes();
    await shortcutHandler(
      { method: 'POST', headers: { 'x-shortcut-token': 't1' }, query: {}, body: '[999, "UPI"]', readableEnded: true },
      rArr
    );
    assert.equal(rArr.statusCode, 400);

    // 3. Infinity ("9"x400) and arithmetic string ("100-50") must be rejected with 400
    const rInf = makeRes();
    await shortcutHandler(
      { method: 'POST', headers: { 'x-shortcut-token': 't1' }, query: {}, body: { amount: '9'.repeat(400) }, readableEnded: true },
      rInf
    );
    assert.equal(rInf.statusCode, 400);

    const rMath = makeRes();
    await shortcutHandler(
      { method: 'POST', headers: { 'x-shortcut-token': 't1' }, query: {}, body: { amount: '100-50' }, readableEnded: true },
      rMath
    );
    assert.equal(rMath.statusCode, 400);

    // 4. Split 4-byte UTF-8 emoji across TCP chunks must decode cleanly without replacement chars
    const emojiBuf = Buffer.from(JSON.stringify({ amount: 250, wallet: 'UPI', note: 'Lunch 🍔🍕' }), 'utf8');
    const splitIdx = emojiBuf.indexOf(Buffer.from('🍔')) + 2;
    const reqSplit = makeStreamReq('POST', [emojiBuf.subarray(0, splitIdx), emojiBuf.subarray(splitIdx)], {
      headers: { 'x-shortcut-token': 't1', 'content-type': 'application/json' }
    });
    const rSplit = makeRes();
    await shortcutHandler(reqSplit, rSplit);
    assert.equal(rSplit.statusCode, 200);
    assert.ok(calls.at(-1).body.p_note.includes('Lunch 🍔🍕'));

    // 5. Payload > 64KB must return 413 Payload Too Large
    const bigBuf = Buffer.from(JSON.stringify({ amount: 10, note: 'A'.repeat(70 * 1024) }), 'utf8');
    const reqBig = makeStreamReq('POST', [bigBuf], {
      headers: { 'x-shortcut-token': 't1', 'content-type': 'application/json' }
    });
    const rBig = makeRes();
    await shortcutHandler(reqBig, rBig);
    assert.equal(rBig.statusCode, 413);

    // 6. Idempotency-Key deduplicates duplicate requests without extra RPC writes
    const callsBeforeIdem = calls.length;
    const rIdem1 = makeRes();
    await shortcutHandler(
      {
        method: 'POST',
        headers: { 'x-shortcut-token': 't1', 'idempotency-key': 'req-123' },
        query: {},
        body: { amount: 75, wallet: 'UPI', note: 'Tea' },
        readableEnded: true
      },
      rIdem1
    );
    const afterFirstCount = calls.length;
    const rIdem2 = makeRes();
    await shortcutHandler(
      {
        method: 'POST',
        headers: { 'x-shortcut-token': 't1', 'idempotency-key': 'req-123' },
        query: {},
        body: { amount: 75, wallet: 'UPI', note: 'Tea' },
        readableEnded: true
      },
      rIdem2
    );
    assert.equal(rIdem1.statusCode, 200);
    assert.equal(rIdem2.statusCode, 200);
    assert.equal(rIdem2.body, rIdem1.body);
    assert.ok(afterFirstCount > callsBeforeIdem);
    assert.equal(calls.length, afterFirstCount);
  });
});

test('api/shortcut enforces rate limit when enabled and api/keepalive checks method & CRON_SECRET', async () => {
  process.env.VITE_SUPABASE_URL = 'http://mock-test.supabase.local';
  process.env.VITE_SUPABASE_ANON_KEY = 'mock-anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';
  process.env.SHORTCUT_RATE_LIMIT_MAX = '2';
  process.env.CRON_SECRET = 'super-secret-cron';
  __resetShortcutCachesForTest();

  await withMockFetch(async () => {
    const r1 = makeRes();
    const r2 = makeRes();
    const r3 = makeRes();
    await shortcutHandler({ method: 'GET', headers: {}, query: { token: 'rate-tok' }, readableEnded: true }, r1);
    await shortcutHandler({ method: 'GET', headers: {}, query: { token: 'rate-tok' }, readableEnded: true }, r2);
    await shortcutHandler({ method: 'GET', headers: {}, query: { token: 'rate-tok' }, readableEnded: true }, r3);
    assert.equal(r1.statusCode, 200);
    assert.equal(r2.statusCode, 200);
    assert.equal(r3.statusCode, 429);
    assert.ok(Number(r3.headers['retry-after']) >= 1);

    const kMethod = makeRes();
    await keepaliveHandler({ method: 'POST', headers: { authorization: 'Bearer super-secret-cron' } }, kMethod);
    assert.equal(kMethod.statusCode, 405);

    const kUnauth = makeRes();
    await keepaliveHandler({ method: 'GET', headers: { authorization: 'Bearer wrong' } }, kUnauth);
    assert.equal(kUnauth.statusCode, 401);

    const kOk = makeRes();
    await keepaliveHandler({ method: 'GET', headers: { authorization: 'Bearer super-secret-cron' } }, kOk);
    assert.equal(kOk.statusCode, 200);
    assert.equal(kOk.headers['cache-control'], 'no-store, private');
  });

  process.env.SHORTCUT_RATE_LIMIT_MAX = '0';
});

test('api/shortcut does not resurrect deleted default categories when user has custom categories', async () => {
  process.env.VITE_SUPABASE_URL = 'http://mock-test.supabase.local';
  process.env.VITE_SUPABASE_ANON_KEY = 'mock-anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';
  process.env.SHORTCUT_RATE_LIMIT_MAX = '0';
  __resetShortcutCachesForTest();

  const customExpense = ['Coffee', 'Commute', 'Rent', 'Books'];
  const customIncome = ['Freelance'];
  const customAll = [...customExpense, ...customIncome];

  // 1. Updated shortcut_get_meta payload (expense_categories + income_categories)
  await withMockFetch(
    async (calls) => {
      const rMeta = makeRes();
      await shortcutHandler({ method: 'GET', headers: {}, query: { token: 'custom-tok' }, readableEnded: true }, rMeta);
      assert.equal(rMeta.statusCode, 200);
      assert.deepEqual(rMeta.body.categories, customAll);
      assert.deepEqual(rMeta.body.Categories, customAll);
      assert.deepEqual(rMeta.body.category, customAll);
      assert.deepEqual(rMeta.body.Category, customAll);
      assert.deepEqual(rMeta.body.Expense, customExpense);
      assert.deepEqual(rMeta.body.expense, customExpense);
      assert.deepEqual(rMeta.body.Income, customIncome);
      assert.deepEqual(rMeta.body.income, customIncome);

      const rIncomePost = makeRes();
      await shortcutHandler(
        {
          method: 'POST',
          headers: { 'x-shortcut-token': 'custom-tok' },
          query: {},
          body: { amount: 1200, wallet: 'UPI', type: 'income' },
          readableEnded: true
        },
        rIncomePost
      );
      assert.equal(rIncomePost.statusCode, 200);
      assert.equal(calls.at(-1).body.p_category_name, 'Freelance');

      const rExpenseShort = makeRes();
      await shortcutHandler(
        { method: 'GET', headers: {}, query: { token: 'custom-tok', q: '150 cash' }, readableEnded: true },
        rExpenseShort
      );
      assert.equal(rExpenseShort.statusCode, 200);
      assert.equal(calls.at(-1).body.p_category_name, 'Coffee');
    },
    {
      currency: '₹',
      wallets: ['UPI', 'Cash'],
      categories: customAll,
      expense_categories: customExpense,
      income_categories: customIncome
    }
  );

  // 2. Legacy shortcut_get_meta payload (only categories array, 5 custom expense categories, no defaults)
  __resetShortcutCachesForTest();
  const fiveCustomOnly = ['Coffee', 'Commute', 'Rent', 'Books', 'Gym'];
  await withMockFetch(
    async (calls) => {
      const rMeta = makeRes();
      await shortcutHandler({ method: 'GET', headers: {}, query: { token: 'legacy-tok' }, readableEnded: true }, rMeta);
      assert.equal(rMeta.statusCode, 200);
      assert.deepEqual(rMeta.body.categories, fiveCustomOnly);
      assert.deepEqual(rMeta.body.Expense, fiveCustomOnly);
      assert.deepEqual(rMeta.body.Income, []);
      assert.deepEqual(rMeta.body.income, []);

      const rIncomeShort = makeRes();
      await shortcutHandler(
        { method: 'GET', headers: {}, query: { token: 'legacy-tok', q: 'cash +500' }, readableEnded: true },
        rIncomeShort
      );
      assert.equal(rIncomeShort.statusCode, 200);
      assert.equal(calls.at(-1).body.p_category_name, '');
      assert.equal(calls.at(-1).body.p_note, '');
    },
    {
      currency: '₹',
      wallets: ['UPI', 'Cash'],
      categories: fiveCustomOnly
    }
  );

  // 3. Explicit empty categories [] stays empty; omitted categories falls back to defaults
  __resetShortcutCachesForTest();
  await withMockFetch(
    async () => {
      const rEmpty = makeRes();
      await shortcutHandler({ method: 'GET', headers: {}, query: { token: 'empty-tok' }, readableEnded: true }, rEmpty);
      assert.equal(rEmpty.statusCode, 200);
      assert.deepEqual(rEmpty.body.categories, []);
      assert.deepEqual(rEmpty.body.Expense, []);
      assert.deepEqual(rEmpty.body.Income, []);
    },
    { currency: '₹', wallets: ['Cash'], categories: [], expense_categories: [], income_categories: [] }
  );

  __resetShortcutCachesForTest();
  await withMockFetch(
    async () => {
      const rFallback = makeRes();
      await shortcutHandler({ method: 'GET', headers: {}, query: { token: 'missing-tok' }, readableEnded: true }, rFallback);
      assert.equal(rFallback.statusCode, 200);
      assert.deepEqual(rFallback.body.Expense, [
        'Food',
        'Grocery',
        'Transport',
        'Shopping',
        'Entertainment',
        'Bills',
        'Other'
      ]);
      assert.deepEqual(rFallback.body.Income, ['Money In', 'Other']);
      assert.deepEqual(rFallback.body.categories, [
        'Food',
        'Grocery',
        'Transport',
        'Shopping',
        'Entertainment',
        'Bills',
        'Other',
        'Money In'
      ]);
    },
    { currency: '₹', wallets: ['Cash'] }
  );
});

test('api/shortcut uses SUPABASE_SERVICE_ROLE_KEY (and SUPABASE_SECRET_KEY sb_secret_), rejects missing service key, and prevents numeric non-amount fallback', async () => {
  process.env.VITE_SUPABASE_URL = 'http://mock-test.supabase.local';
  process.env.VITE_SUPABASE_ANON_KEY = 'mock-anon-key';
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_SECRET_KEY;
  process.env.SHORTCUT_RATE_LIMIT_MAX = '0';
  __resetShortcutCachesForTest();

  // Must fail with 500 when SUPABASE_SERVICE_ROLE_KEY / SUPABASE_SECRET_KEY is missing even if anon key is set
  const rMissingKey = makeRes();
  await shortcutHandler(
    { method: 'POST', headers: { 'x-shortcut-token': 't1' }, query: {}, body: { amount: 50 }, readableEnded: true },
    rMissingKey
  );
  assert.equal(rMissingKey.statusCode, 500);

  // Supports modern Supabase sb_secret_ key via SUPABASE_SECRET_KEY alias without sending Bearer JWT header
  process.env.SUPABASE_SECRET_KEY = '  "sb_secret_mock_key_123"  ';
  __resetShortcutCachesForTest();
  await withMockFetch(async (calls) => {
    const rSecretAlias = makeRes();
    await shortcutHandler(
      { method: 'GET', headers: { 'x-shortcut-token': 't1' }, query: {}, readableEnded: true },
      rSecretAlias
    );
    assert.equal(rSecretAlias.statusCode, 200);
    assert.equal(calls.at(-1)?.headers?.apikey, 'sb_secret_mock_key_123');
    assert.equal(calls.at(-1)?.headers?.authorization, undefined);
  });

  delete process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';
  __resetShortcutCachesForTest();

  await withMockFetch(async (calls) => {
    // Numeric note/wallet/category/type must never be misparsed as amount
    for (const badBody of [
      { wallet: 'Cash', category: 'Food', type: 'expense', note: '1234' },
      { wallet: '42', category: 'Food', type: 'expense', note: 'Coffee' },
      { wallet: 'Cash', category: '99', type: 'expense' },
      { wallet: 'Cash', account: '555', type: '10' }
    ]) {
      const rBad = makeRes();
      await shortcutHandler(
        { method: 'POST', headers: { 'x-shortcut-token': 't1' }, query: {}, body: badBody, readableEnded: true },
        rBad
      );
      assert.equal(rBad.statusCode, 400);
    }

    // Valid POST verifies SUPABASE_SERVICE_ROLE_KEY header is used and POST shorthand works
    const rOk = makeRes();
    await shortcutHandler(
      { method: 'POST', headers: { 'x-shortcut-token': 't1' }, query: {}, body: { q: '150 cash food lunch' }, readableEnded: true },
      rOk
    );
    assert.equal(rOk.statusCode, 200);
    assert.equal(calls.at(-1).headers.apikey, 'mock-service-role-key');
    assert.equal(calls.at(-1).body.p_amount, 150);
    assert.equal(calls.at(-1).body.p_wallet_name, 'Cash');
  });
});

test('api/shortcut returns proper 401/400/500 statuses, formats multi-currency banners, and enforces IP + distributed rate limits', async () => {
  process.env.VITE_SUPABASE_URL = 'http://mock-test.supabase.local';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';
  process.env.SHORTCUT_RATE_LIMIT_MAX = '0';
  __resetShortcutCachesForTest();

  // 1. executeShortcutRpc returns 401 for invalid token, 400 for business validation errors, and masks raw DB errors
  await withMockFetch(
    async () => {
      const r401 = makeRes();
      await shortcutHandler(
        { method: 'POST', headers: { 'x-shortcut-token': 't1' }, query: {}, body: { amount: 50, wallet: 'UPI' }, readableEnded: true },
        r401
      );
      assert.equal(r401.statusCode, 401);
      assert.ok(r401.body.includes('Invalid Shortcut Token'));
    },
    null,
    async () => new Response(JSON.stringify({ error: 'Invalid Shortcut Token' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  );

  __resetShortcutCachesForTest();
  await withMockFetch(
    async () => {
      const r400 = makeRes();
      await shortcutHandler(
        { method: 'POST', headers: { 'x-shortcut-token': 't1' }, query: {}, body: { amount: 50, wallet: 'UPI' }, readableEnded: true },
        r400
      );
      assert.equal(r400.statusCode, 400);
      assert.ok(r400.body.includes('Wallet balance insufficient'));
    },
    null,
    async () => new Response(JSON.stringify({ error: 'Wallet balance insufficient' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  );

  // 2. Multi-currency formatting (USD, JPY, KWD)
  for (const [currency, amount, newBal, expectedAmt, expectedBal] of [
    ['USD', 42.5, 1250.75, '$42.50', '$1,250.75'],
    ['JPY', 500, 12000, '¥500', '¥12,000'],
    ['KWD', 12.345, 100.5, 'KWD 12.345', 'KWD 100.500']
  ]) {
    __resetShortcutCachesForTest();
    await withMockFetch(
      async () => {
        const res = makeRes();
        await shortcutHandler(
          { method: 'POST', headers: { 'x-shortcut-token': 't1' }, query: {}, body: { amount, wallet: 'UPI' }, readableEnded: true },
          res
        );
        assert.equal(res.statusCode, 200);
        assert.ok(res.body.includes(expectedAmt), `Expected ${expectedAmt} in ${res.body}`);
        assert.ok(res.body.includes(expectedBal), `Expected ${expectedBal} in ${res.body}`);
      },
      null,
      async () =>
        new Response(
          JSON.stringify({
            amount,
            wallet_name: 'Global Card',
            category_name: 'Food',
            type: 'expense',
            currency,
            new_balance: newBal
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );
  }

  // 3. IP rate limiting blocks invalid-token spraying BEFORE any Supabase call
  process.env.SHORTCUT_RATE_LIMIT_MAX = '2';
  __resetShortcutCachesForTest();
  await withMockFetch(
    async (calls) => {
      for (const badToken of ['bad-a', 'bad-b']) {
        const res = makeRes();
        await shortcutHandler(
          {
            method: 'GET',
            headers: { 'x-forwarded-for': '203.0.113.55' },
            query: { token: badToken },
            readableEnded: true
          },
          res
        );
        assert.equal(res.statusCode, 401);
      }
      const callsBeforeBlocked = calls.length;
      const rBlocked = makeRes();
      await shortcutHandler(
        {
          method: 'GET',
          headers: { 'x-forwarded-for': '203.0.113.55' },
          query: { token: 'bad-c' },
          readableEnded: true
        },
        rBlocked
      );
      assert.equal(rBlocked.statusCode, 429);
      assert.equal(calls.length, callsBeforeBlocked, 'Blocked IP spray must not hit Supabase');
    },
    () => ({ error: 'Invalid Shortcut Token' })
  );

  // 4. Distributed Upstash/KV store interface integration
  process.env.UPSTASH_REDIS_REST_URL = 'https://mock-upstash.local';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'upstash-tok';
  process.env.SHORTCUT_RATE_LIMIT_MAX = '2';
  __resetShortcutCachesForTest();
  const redisCounts = new Map();
  await withMockFetch(
    async () => {
      const r1 = makeRes();
      const r2 = makeRes();
      const r3 = makeRes();
      await shortcutHandler({ method: 'GET', headers: { 'x-shortcut-token': 'up-tok', 'x-forwarded-for': '198.51.100.1' }, query: {}, readableEnded: true }, r1);
      await shortcutHandler({ method: 'GET', headers: { 'x-shortcut-token': 'up-tok', 'x-forwarded-for': '198.51.100.2' }, query: {}, readableEnded: true }, r2);
      await shortcutHandler({ method: 'GET', headers: { 'x-shortcut-token': 'up-tok', 'x-forwarded-for': '198.51.100.3' }, query: {}, readableEnded: true }, r3);
      assert.equal(r1.statusCode, 200);
      assert.equal(r2.statusCode, 200);
      assert.equal(r3.statusCode, 429);
      const hashedUpTok = crypto.createHash('sha256').update('up-tok').digest('hex').slice(0, 32);
      assert.equal(redisCounts.get(`tolv:rl:token:${hashedUpTok}`), 3);
      assert.equal(redisCounts.has('tolv:rl:token:up-tok'), false);
    },
    null,
    async (url, init) => {
      if (url.includes('/pipeline')) {
        const cmds = JSON.parse(init?.body || '[]');
        const key = cmds?.[0]?.[1];
        const nextCount = (redisCounts.get(key) || 0) + 1;
        redisCounts.set(key, nextCount);
        return new Response(JSON.stringify([{ result: nextCount }, { result: 60000 }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return null;
    }
  );
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;

  // 5. Legacy GET mutations warn via Deprecation header and can be gated by ALLOW_LEGACY_GET_SHORTCUT=false while Mode 3 stays open
  process.env.SHORTCUT_RATE_LIMIT_MAX = '0';
  __resetShortcutCachesForTest();
  await withMockFetch(async () => {
    const rDeprecated = makeRes();
    await shortcutHandler(
      { method: 'GET', headers: {}, query: { token: 't1', q: '100 cash food' }, readableEnded: true },
      rDeprecated
    );
    assert.equal(rDeprecated.statusCode, 200);
    assert.equal(rDeprecated.headers.deprecation, 'true');
    assert.ok(rDeprecated.headers.warning);

    process.env.ALLOW_LEGACY_GET_SHORTCUT = 'false';
    const rBlockedGet = makeRes();
    await shortcutHandler(
      { method: 'GET', headers: { 'x-shortcut-token': 't1' }, query: { q: '100 cash food' }, readableEnded: true },
      rBlockedGet
    );
    assert.equal(rBlockedGet.statusCode, 405);

    const rMetaReadOnly = makeRes();
    await shortcutHandler(
      { method: 'GET', headers: { 'x-shortcut-token': 't1' }, query: {}, readableEnded: true },
      rMetaReadOnly
    );
    assert.equal(rMetaReadOnly.statusCode, 200);
    assert.deepEqual(rMetaReadOnly.body.types, ['Expense', 'Income']);
    delete process.env.ALLOW_LEGACY_GET_SHORTCUT;
  });

  // Stringified RPC response for shortcut_get_meta still parses into valid iOS Shortcuts dictionary keys
  await withMockFetch(
    async () => {
      const rMetaStringJson = makeRes();
      await shortcutHandler(
        { method: 'GET', headers: {}, query: { token: 'string-meta-tok' }, readableEnded: true },
        rMetaStringJson
      );
      assert.equal(rMetaStringJson.statusCode, 200);
      assert.deepEqual(rMetaStringJson.body.types, ['Expense', 'Income']);
      assert.deepEqual(rMetaStringJson.body.wallets, ['UPI', 'Cash']);
    },
    () => JSON.stringify({ wallets: ['UPI', 'Cash'], categories: ['Food'] })
  );

  // 6. keepalive masks raw database errors
  process.env.CRON_SECRET = 'super-secret-cron';
  await withMockFetch(
    async () => {
      const kErr = makeRes();
      await keepaliveHandler({ method: 'GET', headers: { authorization: 'Bearer super-secret-cron' } }, kErr);
      assert.equal(kErr.statusCode, 500);
      assert.deepEqual(kErr.body, { error: 'Keep-alive ping failed' });
    },
    null,
    async (url) => {
      if (url.endsWith('/rpc/keep_alive_ping')) {
        return new Response(JSON.stringify({ message: 'internal relation secret_table error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return null;
    }
  );
});

test('api/shortcut rejects sb_publishable, masked, and anon JWT server keys and strips hidden whitespace', async () => {
  const savedEnv = { ...process.env };
  try {
    process.env.VITE_SUPABASE_URL = 'http://mock-test.supabase.local';
    process.env.VITE_SUPABASE_ANON_KEY = 'mock-anon-key';
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SECRET_KEY;
    process.env.SHORTCUT_RATE_LIMIT_MAX = '0';

    // 1. Rejects sb_publishable_ key before hitting Supabase
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_publishable_wrong_key';
    __resetShortcutCachesForTest();
    await withMockFetch(async (calls) => {
      const rPub = makeRes();
      await shortcutHandler({ method: 'GET', headers: {}, query: { token: 't1' }, readableEnded: true }, rPub);
      assert.equal(rPub.statusCode, 500);
      assert.match(String(rPub.body), /publishable key/i);
      assert.equal(calls.length, 0);
    });

    // 2. Rejects masked/truncated key
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_••••1234';
    __resetShortcutCachesForTest();
    await withMockFetch(async (calls) => {
      const rMask = makeRes();
      await shortcutHandler({ method: 'GET', headers: {}, query: { token: 't1' }, readableEnded: true }, rMask);
      assert.equal(rMask.statusCode, 500);
      assert.match(String(rMask.body), /masked or truncated/i);
      assert.equal(calls.length, 0);
    });

    // 3. Rejects legacy anon JWT
    const headerSeg = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const anonPayload = Buffer.from(JSON.stringify({ role: 'anon', ref: 'mock' })).toString('base64url');
    process.env.SUPABASE_SERVICE_ROLE_KEY = `${headerSeg}.${anonPayload}.sig`;
    __resetShortcutCachesForTest();
    await withMockFetch(async (calls) => {
      const rAnon = makeRes();
      await shortcutHandler({ method: 'GET', headers: {}, query: { token: 't1' }, readableEnded: true }, rAnon);
      assert.equal(rAnon.statusCode, 500);
      assert.match(String(rAnon.body), /legacy anon jwt/i);
      assert.equal(calls.length, 0);
    });

    // 4. Strips zero-width chars, quotes, and stray newlines + falls back cleanly when SERVICE_ROLE holds publishable key
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_publishable_stale_var';
    process.env.SUPABASE_SECRET_KEY = '"\u200Bsb_secret_clean\n_key\uFEFF"';
    __resetShortcutCachesForTest();
    await withMockFetch(async (calls) => {
      const rOk = makeRes();
      await shortcutHandler({ method: 'GET', headers: {}, query: { token: 't1' }, readableEnded: true }, rOk);
      assert.equal(rOk.statusCode, 200);
      assert.equal(calls.at(-1).headers.apikey, 'sb_secret_clean_key');
      assert.equal(calls.at(-1).headers.authorization, undefined);
    });
  } finally {
    process.env = savedEnv;
    __resetShortcutCachesForTest();
  }
});

test('api/shortcut ?diagnose=1 requires valid user JWT and reports non-secret Vercel config mismatches', async () => {
  const savedEnv = { ...process.env };
  const originalFetch = globalThis.fetch;
  try {
    process.env.VITE_SUPABASE_URL = 'http://mock-test.supabase.local';
    process.env.VITE_SUPABASE_ANON_KEY = 'sb_publishable_client_key';
    process.env.SUPABASE_URL = 'http://other-project.supabase.local';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_bad_primary';
    process.env.SUPABASE_SECRET_KEY = 'sb_secret_working_alt';
    process.env.SHORTCUT_RATE_LIMIT_MAX = '0';
    __resetShortcutCachesForTest();

    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      const headers =
        init?.headers instanceof Headers
          ? Object.fromEntries(init.headers.entries())
          : (init?.headers || {});
      const apikey = headers.apikey || headers.Apikey;

      if (url === 'http://mock-test.supabase.local/auth/v1/user') {
        if (headers.authorization === 'Bearer valid-user-jwt' || headers.Authorization === 'Bearer valid-user-jwt') {
          return new Response(JSON.stringify({ id: 'user-uuid-123' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({ error: 'Invalid JWT' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      if (url.includes('/rest/v1/user_settings')) {
        if (url.startsWith('http://other-project.supabase.local') && apikey === 'sb_secret_bad_primary') {
          return new Response(JSON.stringify({ message: 'Invalid API key' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        const parsedUrl = new URL(url);
        const uidFilter = parsedUrl.searchParams.get('user_id');
        const tokFilter = parsedUrl.searchParams.get('shortcut_token');
        const rows = uidFilter === 'eq.user-uuid-123' && tokFilter === 'eq.t1'
          ? [{ user_id: 'user-uuid-123' }]
          : [];
        return new Response(JSON.stringify(rows), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      if (url.endsWith('/rpc/shortcut_get_meta')) {
        if (url.startsWith('http://other-project.supabase.local') && apikey === 'sb_secret_bad_primary') {
          return new Response(JSON.stringify({ message: 'Invalid API key' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (apikey === 'sb_secret_working_alt') {
          return new Response(
            JSON.stringify({ wallets: ['UPI', 'Cash'], categories: ['Food & Drinks'] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.startsWith('http://mock-test.supabase.local') && apikey === 'sb_secret_bad_primary') {
          return new Response(JSON.stringify({ message: 'Invalid API key' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
          });
        }
      }
      return new Response('{}', { status: 404 });
    };

    // 1. Rejects unauthenticated diagnostics call with no metadata leak
    const rNoAuth = makeRes();
    await shortcutHandler(
      { method: 'GET', headers: {}, query: { diagnose: '1', token: 't1' }, readableEnded: true },
      rNoAuth
    );
    assert.equal(rNoAuth.statusCode, 401);
    assert.equal(rNoAuth.body.diagnostics, undefined);

    // 2. Rejects bad JWT
    const rBadJwt = makeRes();
    await shortcutHandler(
      {
        method: 'GET',
        headers: { authorization: 'Bearer wrong-jwt' },
        query: { diagnose: '1', token: 't1' },
        readableEnded: true
      },
      rBadJwt
    );
    assert.equal(rBadJwt.statusCode, 401);
    assert.equal(rBadJwt.body.diagnostics, undefined);

    // 3. Authenticated call reports exact alternate-key & mismatch diagnostics with zero secret values
    const rDiag = makeRes();
    await shortcutHandler(
      {
        method: 'GET',
        headers: { authorization: 'Bearer valid-user-jwt' },
        query: { diagnose: '1', token: 't1' },
        readableEnded: true
      },
      rDiag
    );
    assert.equal(rDiag.statusCode, 500);
    assert.equal(rDiag.body.ok, false);
    assert.equal(rDiag.body.diagnostics.urlSource, 'SUPABASE_URL');
    assert.equal(rDiag.body.diagnostics.urlMatchesClientUrl, false);
    assert.equal(rDiag.body.diagnostics.keySource, 'SUPABASE_SERVICE_ROLE_KEY');
    assert.equal(rDiag.body.diagnostics.bothKeyVarsSet, true);
    assert.equal(rDiag.body.diagnostics.keyKind, 'sb_secret');
    assert.equal(rDiag.body.diagnostics.alternateKeyWorks, true);
    assert.equal(rDiag.body.diagnostics.clientUrlWorksWithServerKey, false);
    assert.equal(JSON.stringify(rDiag.body).includes('sb_secret_bad_primary'), false);
    assert.equal(JSON.stringify(rDiag.body).includes('sb_secret_working_alt'), false);

    // 4. Healthy configuration returns ok: true + wallet/category counts
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    __resetShortcutCachesForTest();
    const rHealthy = makeRes();
    await shortcutHandler(
      {
        method: 'GET',
        headers: { authorization: 'Bearer valid-user-jwt' },
        query: { diagnose: '1', token: 't1' },
        readableEnded: true
      },
      rHealthy
    );
    assert.equal(rHealthy.statusCode, 200);
    assert.equal(rHealthy.body.ok, true);
    assert.equal(rHealthy.body.walletCount, 2);
    assert.equal(rHealthy.body.categoryCount, 1);
    assert.equal(rHealthy.body.diagnostics.keySource, 'SUPABASE_SECRET_KEY');
    assert.equal(rHealthy.body.diagnostics.urlMatchesClientUrl, true);

    // 5. Rejects token owned by a different user with 403 before calling shortcut_get_meta
    let metaCalledForForeign = false;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (input, init = {}) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.endsWith('/rpc/shortcut_get_meta')) metaCalledForForeign = true;
      return prevFetch(input, init);
    };
    const rForbidden = makeRes();
    await shortcutHandler(
      {
        method: 'GET',
        headers: { authorization: 'Bearer valid-user-jwt' },
        query: { diagnose: '1', token: 'foreign-user-token' },
        readableEnded: true
      },
      rForbidden
    );
    assert.equal(rForbidden.statusCode, 403);
    assert.equal(metaCalledForForeign, false);
  } finally {
    globalThis.fetch = originalFetch;
    process.env = savedEnv;
    __resetShortcutCachesForTest();
  }
});

test('api/shortcut preserves 3-decimal KWD amounts and hashes token rate-limit keys', async () => {
  const savedEnv = { ...process.env };
  try {
    process.env.VITE_SUPABASE_URL = 'http://mock-test.supabase.local';
    process.env.VITE_SUPABASE_ANON_KEY = 'mock-anon-key';
    process.env.SUPABASE_SECRET_KEY = 'sb_secret_working_key';
    process.env.SHORTCUT_RATE_LIMIT_MAX = '10';
    process.env.UPSTASH_REDIS_REST_URL = 'https://mock-upstash.local';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'upstash-tok';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    __resetShortcutCachesForTest();

    const upstashBodies = [];
    await withMockFetch(
      async (calls) => {
        const rPost = makeRes();
        await shortcutHandler(
          {
            method: 'POST',
            headers: { 'x-shortcut-token': 'raw-secret-token-kwd' },
            query: {},
            body: { amount: 12.345, wallet: 'KWD Card', note: 'Lunch' },
            readableEnded: true
          },
          rPost
        );
        assert.equal(rPost.statusCode, 200);
        assert.equal(calls.at(-1).body.p_amount, 12.345);

        const rShort = makeRes();
        await shortcutHandler(
          {
            method: 'GET',
            headers: { 'x-shortcut-token': 'raw-secret-token-kwd' },
            query: { q: '1.234 kwd card coffee' },
            readableEnded: true
          },
          rShort
        );
        assert.equal(rShort.statusCode, 200);
        assert.equal(calls.at(-1).body.p_amount, 1.234);

        const hasRawTokenKey = upstashBodies.some((body) => body.includes('raw-secret-token-kwd'));
        assert.equal(hasRawTokenKey, false);
        assert.ok(upstashBodies.some((body) => body.includes('tolv:rl:token:')));
      },
      {
        currency: 'KWD',
        wallets: ['KWD Card'],
        categories: ['Food & Drinks'],
        wallet_currencies: { 'KWD Card': 'KWD' }
      },
      async (url, init) => {
        if (url.includes('mock-upstash.local') && url.endsWith('/pipeline')) {
          upstashBodies.push(String(init?.body || ''));
          return new Response(JSON.stringify([{ result: 1 }, { result: 60000 }]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return null;
      }
    );
  } finally {
    process.env = savedEnv;
    __resetShortcutCachesForTest();
  }
});
