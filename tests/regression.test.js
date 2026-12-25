import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createConfiguredSupabaseClient } from '../src/supabaseClient.js';
import {
  computeAnalytics,
  computeCurrentMonthCatTotals,
  computePeriodPulseSummary,
  computeSplitShareFromPreset,
  computeSplitSummary,
  findMatchingCategoryObj,
  formatTransferNote,
  hasOAuthParamsInUrl,
  parseShortcutCategoryTag,
  parseTransferReceiveTag,
  roundMoney
} from '../src/analytics.js';
import {
  convertCurrencyAmount,
  DEFAULT_RATES_USD,
  formatCurrencyAmount,
  getExchangeRate,
  roundForCurrency
} from '../src/currencies.js';
import {
  readHotCachedWorkspace,
  writeHotCachedWorkspace
} from '../src/storage.js';
import {
  applyChanges,
  insertTransactionSorted,
  sendQueuedEntry,
  sortTransactionsDesc,
  walletChanges,
  withPendingEntries,
  writeTransactionChange
} from '../src/ledger.js';

test('computeAnalytics handles 150k+ rows without Math.min spread stack overflow and buckets trend bars accurately', () => {
  const categories = [{ id: 'cat-1', name: 'Food & Drinks', type: 'expense', icon: '🍔' }];
  const wallets = [{ id: 'w-1', name: 'UPI', balance: 10000 }];
  const nowIso = new Date().toISOString();
  const count = 150000;
  const txs = new Array(count);
  for (let i = 0; i < count; i++) {
    txs[i] = {
      id: `tx-${i}`,
      type: 'expense',
      wallet_id: 'w-1',
      category_id: 'cat-1',
      amount: 10,
      created_at: nowIso
    };
  }

  const result = computeAnalytics({
    transactions: txs,
    categories,
    wallets,
    analyticsRange: 'all',
    resolveTxCategory: () => ({ category: categories[0], cleanNote: '' })
  });

  assert.equal(result.totalExpense, 1500000);
  assert.equal(result.expenseCount, count);
  assert.equal(result.trendBars.at(-1).amount, 1500000);
});

test('hasOAuthParamsInUrl ignores non-OAuth query parameters containing code= substring', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { location: { search: '?barcode=12345&quickAdd=true', hash: '' } };
  assert.equal(hasOAuthParamsInUrl(), false);

  globalThis.window = { location: { search: '?code=oauth_code_123', hash: '' } };
  assert.equal(hasOAuthParamsInUrl(), true);

  globalThis.window = { location: { search: '', hash: '#access_token=jwt' } };
  assert.equal(hasOAuthParamsInUrl(), true);
  globalThis.window = prevWindow;
});

test('parseShortcutCategoryTag strips [cat:Name] regardless of case and leaves clean notes intact', () => {
  assert.deepEqual(parseShortcutCategoryTag('Coffee [CAT:Food & Drinks]'), {
    cleanNote: 'Coffee',
    tagCategoryName: 'Food & Drinks'
  });
  assert.deepEqual(parseShortcutCategoryTag('Regular note [2x]'), {
    cleanNote: 'Regular note [2x]',
    tagCategoryName: null
  });
});

test('walletChanges merges duplicate wallet IDs and writeTransactionChange retries CAS collisions safely', async () => {
  assert.deepEqual(
    walletChanges({ type: 'transfer', wallet_id: 'w1', to_wallet_id: 'w1', amount: 100 }),
    []
  );

  let balance = 1000;
  let forceExternalRace = true;
  const mockDb = {
    from(table) {
      if (table === 'wallets') {
        return {
          select: () => ({
            in: async () => ({ data: [{ id: 'w1', balance }], error: null })
          }),
          update: ({ balance: nextBal }) => ({
            eq: () => ({
              eq: (_, prevBal) => ({
                select: async () => {
                  // Simulate an external concurrent deposit of +250 before our CAS update runs.
                  if (forceExternalRace) {
                    forceExternalRace = false;
                    balance += 250;
                  }
                  if (balance === prevBal) {
                    balance = nextBal;
                    return { data: [{ id: 'w1' }], error: null };
                  }
                  return { data: [], error: null };
                }
              })
            })
          })
        };
      }
      return {};
    }
  };

  const ok = await writeTransactionChange(mockDb, new Map([['w1', 100]]), () => ({
    select: () => ({ single: async () => ({ data: { id: 'tx1' }, error: null }) })
  }));

  assert.equal(ok, true);
  // Initial 1000 + external 250 + our reversed 100 = 1350
  assert.equal(balance, 1350);
});

test('insertTransactionSorted and sortTransactionsDesc preserve descending timestamp order', () => {
  const list = sortTransactionsDesc([
    { id: '1', created_at: '2026-12-01T10:00:00Z' },
    { id: '3', created_at: '2026-12-01T12:00:00Z' },
    { id: '2', created_at: '2026-12-01T11:00:00Z' }
  ]);
  assert.deepEqual(list.map((t) => t.id), ['3', '2', '1']);

  const inserted = insertTransactionSorted(list, { id: '2.5', created_at: '2026-12-01T11:30:00Z' });
  assert.deepEqual(inserted.map((t) => t.id), ['3', '2.5', '2', '1']);
});

test('sendQueuedEntry with atomicRpc option loses 0 updates under 50 concurrent identical deductions', async () => {
  let balance = 10000;
  const rows = new Map();
  const mockDb = {
    async rpc(fn, { p_delta }) {
      assert.equal(fn, 'ledger_adjust_wallet_balance');
      await new Promise((r) => setTimeout(r, Math.random() * 5));
      balance = Math.round((balance + p_delta) * 100) / 100;
      return { data: balance, error: null };
    },
    from() {
      return {
        upsert: (row) => ({
          select: () => ({
            maybeSingle: async () => {
              await new Promise((r) => setTimeout(r, Math.random() * 5));
              rows.set(row.id, row);
              return { data: row, error: null };
            }
          })
        })
      };
    }
  };

  await Promise.all(
    Array.from({ length: 50 }, (_, i) =>
      sendQueuedEntry(
        mockDb,
        {
          tempId: `temp-${i}`,
          payload: { id: `tx-${i}`, user_id: 'u1', wallet_id: 'w1', type: 'expense', amount: 100, created_at: '2026-12-01T12:00:00Z' }
        },
        () => {},
        { atomicRpc: true }
      )
    )
  );

  assert.equal(rows.size, 50);
  assert.equal(balance, 5000);
});

test('computeAnalytics computes runway, streaks, category deltas, merchants, wallet cashflow, heatmap, and Pareto share', () => {
  const now = new Date();
  const daysAgoIso = (daysAgo, hour = 10) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, 0, 0, 0);
    return d.toISOString();
  };

  const categories = [
    { id: 'c-food', name: 'Food & Drinks', type: 'expense', icon: '🍔', monthly_budget: 3000 },
    { id: 'c-travel', name: 'Transport', type: 'expense', icon: '⛽', monthly_budget: null },
    { id: 'c-sal', name: 'Salary', type: 'income', icon: '💰', monthly_budget: null }
  ];
  const wallets = [
    { id: 'w-upi', name: 'UPI', balance: 6000 },
    { id: 'w-cash', name: 'Cash', balance: 4000 }
  ];

  const txs = [
    // Current 7D period
    { id: '1', type: 'income', wallet_id: 'w-upi', category_id: 'c-sal', amount: 10000, created_at: daysAgoIso(5, 9) },
    { id: '2', type: 'expense', wallet_id: 'w-upi', category_id: 'c-food', amount: 1000, note: 'Swiggy', created_at: daysAgoIso(6, 20) },
    { id: '3', type: 'expense', wallet_id: 'w-cash', category_id: 'c-food', amount: 200, note: 'Swiggy', created_at: daysAgoIso(2, 13) },
    { id: '4', type: 'expense', wallet_id: 'w-upi', category_id: 'c-travel', amount: 300, note: 'Metro', created_at: daysAgoIso(2, 18) },
    { id: '5', type: 'transfer', wallet_id: 'w-upi', to_wallet_id: 'w-cash', amount: 500, created_at: daysAgoIso(1, 12) },
    // Previous 7D period (daysAgo 7..13) for period-over-period delta
    { id: '6', type: 'expense', wallet_id: 'w-upi', category_id: 'c-food', amount: 600, note: 'Lunch', created_at: daysAgoIso(9, 13) }
  ];

  const res = computeAnalytics({
    transactions: txs,
    categories,
    wallets,
    analyticsRange: 'week',
    resolveTxCategory: (tx) => ({
      category: categories.find((c) => c.id === tx.category_id) || null,
      cleanNote: tx.note || ''
    })
  });

  // Totals & flows
  assert.equal(res.totalExpense, 1500);
  assert.equal(res.grossOutflow, 1500);
  assert.equal(res.totalIncome, 10000);
  assert.equal(res.transferCount, 1);
  assert.equal(res.transferVolume, 500);

  // Period-over-period deltas: prev food was 600, cur food is 1200 (+100%)
  const foodCat = res.categoryBreakdown.find((c) => c.id === 'c-food');
  assert.equal(foodCat.amount, 1200);
  assert.equal(foodCat.prevAmount, 600);
  assert.equal(foodCat.deltaPct, 100);
  assert.equal(res.expenseDeltaPct, 150);

  // Runway & streaks (active days in 7D: daysAgo 6 and daysAgo 2 -> gap days 5,4,3 = 3-day streak)
  assert.equal(res.totalLiquidBalance, 10000);
  assert.ok(res.cashRunwayDays > 0);
  assert.equal(res.longestNoSpendStreak, 3);
  assert.equal(res.currentNoSpendStreak, 2); // daysAgo 1 and 0 have no expenses

  // Merchants leaderboard
  assert.equal(res.topMerchants[0].name, 'Swiggy');
  assert.equal(res.topMerchants[0].count, 2);
  assert.equal(res.topMerchants[0].amount, 1200);

  // Wallet cashflow matrix
  const upiFlow = res.walletCashflow.find((w) => w.id === 'w-upi');
  assert.equal(upiFlow.inflow, 10000);
  assert.equal(upiFlow.outflow, 1300);
  assert.equal(upiFlow.transferNet, -500);
  assert.equal(upiFlow.net, 8200);

  // Heatmap (always 35 cells) & Pace series & Income breakdown
  assert.equal(res.calendarHeatmap.length, 35);
  assert.equal(res.paceSeries.length, 7);
  assert.equal(res.incomeBreakdown[0].name, 'Salary');
  assert.equal(res.p90Ticket, 1000);
  assert.ok(res.paretoTop20PctShare >= 60);
});

test('viewport safe-area, status bar, and dock lens invariants stay intact across builds', () => {
  const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const indexCss = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  const appJsx = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  const themesJs = readFileSync(new URL('../src/themes.js', import.meta.url), 'utf8');

  // Keep full-bleed standalone height (100lvh) and unconstrained inset: 0 on body/#root so iOS PWA never shows a bottom black bar
  for (const source of [indexHtml, indexCss]) {
    const htmlBlock = source.match(/:root,\s*html\s*\{[^}]*\}/);
    assert.ok(htmlBlock, 'Expected :root, html rule');
    assert.equal(htmlBlock[0].includes('100dvh'), false, ':root, html must avoid 100dvh bottom chin on iOS PWA');
    assert.ok(htmlBlock[0].includes('height: 100%'), ':root, html must set height: 100%');
    assert.ok(source.includes('height: 100lvh'), 'Expected full-bleed 100lvh height for standalone PWA');

    const bodyBlock = source.match(/body,\s*#root\s*\{[^}]*\}/);
    assert.ok(bodyBlock, 'Expected body, #root rule');
    assert.ok(bodyBlock[0].includes('inset: 0'), 'body, #root must pin all four edges via inset: 0');
    assert.equal(
      bodyBlock[0].includes('height: 100%'),
      false,
      'body, #root must not overconstrain inset: 0 with height: 100%'
    );
  }

  assert.ok(indexHtml.includes('black-translucent'), 'Use black-translucent for edge-to-edge full-screen iOS PWA without bottom chin');
  assert.ok(themesJs.includes("'black-translucent'"), 'Keep status bar style at black-translucent across theme switches');
  assert.ok(indexCss.includes('--v-dock-bottom:'), 'Expected shared --v-dock-bottom token');
  assert.ok(indexCss.includes('@media (display-mode: standalone)'), 'Expected standalone PWA safe-area adjustment');
  assert.ok(indexCss.includes('--v-lens-top-offset:') && indexCss.includes('--v-lens-bottom-offset:'), 'Expected flat/tactile lens vertical offset tokens');
  assert.ok(/@layer utilities\s*\{[\s\S]*?\.app-safe-top\s*\{/.test(indexCss), '.app-safe-top must live inside @layer utilities');
  assert.equal(appJsx.includes("height: 'env(safe-area-inset-top, 0px)'"), false, 'Avoid fixed top-0 bar triggering iOS edge blur');
  assert.equal(/<header[^>]*theme\.bg/.test(appJsx), false, 'Nested header must stay transparent over root v-bg so vignette does not compress into a dark bar');
  assert.equal(/<aside[^>]*theme\.bg/.test(appJsx), false, 'Nested sidebar must stay transparent over root v-bg so vignette does not compress into a dark edge');
  assert.ok(themesJs.includes("meta.setAttribute('content', p.canvas)"), 'Expected in-place theme-color update');
  assert.ok(appJsx.includes('--v-dock-bottom'), 'Expected dock positioning bound to --v-dock-bottom');
  assert.ok(appJsx.includes('w-1/4 rounded-full pointer-events-none'), 'Expected inner 4-column lens track');
});

test('CALC-1 & CALC-4 & CALC-5: formatCurrencyAmount preserves negative signs, sanitizes bad FX rates, and keeps 3-decimal transfer tags', () => {
  // CALC-1: negative formatting by default, no -0, and opt-out via { signed: false }
  assert.equal(formatCurrencyAmount(-250.5, 'USD'), '-$250.5');
  assert.equal(formatCurrencyAmount(-12.345, 'KWD'), '-KWD 12.345');
  assert.equal(formatCurrencyAmount(-0.001, 'USD'), '$0');
  assert.equal(formatCurrencyAmount(-0.001, 'USD', { minimumFractionDigits: 2 }), '$0.00');
  assert.equal(formatCurrencyAmount(-250.5, 'USD', { signed: false }), '$250.5');

  // CALC-4: corrupt rates (0, negative, NaN) never overwrite valid DEFAULT_RATES_USD
  const badRates = { INR: 0, EUR: -2, GBP: Number.NaN, USD: null };
  assert.equal(
    getExchangeRate('USD', 'INR', badRates),
    getExchangeRate('USD', 'INR', DEFAULT_RATES_USD)
  );
  assert.equal(
    convertCurrencyAmount(100, 'USD', 'EUR', badRates),
    convertCurrencyAmount(100, 'USD', 'EUR', DEFAULT_RATES_USD)
  );

  // CALC-5: 3-decimal precision preserved in transfer receive tags
  const tagged = formatTransferNote('KWD wire', 12.345);
  assert.equal(tagged, 'KWD wire [recv:12.345]');
  assert.equal(parseTransferReceiveTag(tagged).receiveAmount, 12.345);
});

test('CALC-2, CALC-8, CALC-9, CALC-13: analytics isolates split currencies, uses actual weekday/weekend counts, hides foreign budgets, and clamps future custom ranges', () => {
  const categories = [
    { id: 'c-food', name: 'Food', type: 'expense', icon: '🍔', monthly_budget: 5000 }
  ];
  const wallets = [
    { id: 'w-inr', name: 'UPI', balance: 10000, currency: 'INR' },
    { id: 'w-usd', name: 'Wise', balance: 500, currency: 'USD' }
  ];

  // CALC-2: cross-currency settlement ignored in computeSplitSummary
  const splitSum = computeSplitSummary(
    [
      { id: 's-1', type: 'expense', wallet_id: 'w-usd', amount: 100, my_share: 50, note: 'Dinner [with:Sam]', created_at: '2026-12-01T12:00:00Z' },
      { id: 'settle-wrong', type: 'income', wallet_id: 'w-inr', amount: 50, split_parent_id: 's-1', created_at: '2026-12-02T12:00:00Z' },
      { id: 'settle-right', type: 'income', wallet_id: 'w-usd', amount: 20, split_parent_id: 's-1', created_at: '2026-12-02T12:00:00Z' }
    ],
    wallets,
    'INR'
  );
  assert.equal(splitSum.splitInfoById.get('s-1').settledAmount, 20);
  assert.equal(splitSum.splitInfoById.get('s-1').pendingOwed, 30);

  // CALC-8: Mon..Wed (2026-11-02 to 2026-11-04) has 3 weekdays and 0 weekend days
  const monWedRes = computeAnalytics({
    transactions: [
      { id: 't1', type: 'expense', wallet_id: 'w-inr', category_id: 'c-food', amount: 300, created_at: '2026-11-02T10:00:00' },
      { id: 't2', type: 'expense', wallet_id: 'w-inr', category_id: 'c-food', amount: 600, created_at: '2026-11-04T10:00:00' }
    ],
    categories,
    wallets,
    analyticsRange: 'custom',
    customStartDate: '2026-11-02',
    customEndDate: '2026-11-04',
    currencyFilter: 'INR',
    homeCurrency: 'INR',
    resolveTxCategory: (tx) => ({ category: categories[0], cleanNote: tx.note || '' })
  });
  assert.equal(monWedRes.weekendVsWeekday.weekdayDailyAvg, 300);
  assert.equal(monWedRes.weekendVsWeekday.weekendDailyAvg, 0);

  // CALC-9: foreign currency view returns empty budgetedCategories and null currentMonthSafeDaily
  const usdRes = computeAnalytics({
    transactions: [
      { id: 'u1', type: 'expense', wallet_id: 'w-usd', category_id: 'c-food', amount: 40, created_at: new Date().toISOString() }
    ],
    categories,
    wallets,
    analyticsRange: 'month',
    currencyFilter: 'USD',
    homeCurrency: 'INR',
    resolveTxCategory: (tx) => ({ category: categories[0], cleanNote: tx.note || '' })
  });
  assert.deepEqual(usdRes.budgetedCategories, []);
  assert.equal(usdRes.currentMonthSafeDaily, null);

  // CALC-13: future custom range clamps effectiveDays to today
  const now = new Date();
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const startPast = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 4);
  const endFuture = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30);
  const clampedRes = computeAnalytics({
    transactions: [
      { id: 'c1', type: 'expense', wallet_id: 'w-inr', category_id: 'c-food', amount: 500, created_at: startPast.toISOString() }
    ],
    categories,
    wallets,
    analyticsRange: 'custom',
    customStartDate: fmt(startPast),
    customEndDate: fmt(endFuture),
    currencyFilter: 'INR',
    homeCurrency: 'INR',
    resolveTxCategory: (tx) => ({ category: categories[0], cleanNote: tx.note || '' })
  });
  assert.equal(clampedRes.effectiveDays, 5);
  assert.equal(clampedRes.dailyAvgExpense, 100);
  assert.equal(clampedRes.noSpendDays, 4);
});

test('APP-3/CALC-6 & STR-3: writeHotCachedWorkspace preserves backdated pendingSync rows beyond limit and shrinks on QuotaExceededError', () => {
  const prevStorage = globalThis.localStorage;
  const store = new Map();
  let failOnceOnLarge = false;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      if (failOnceOnLarge && String(v).length > 5000) {
        failOnceOnLarge = false;
        const err = new Error('Quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
      store.set(k, String(v));
    },
    removeItem: (k) => store.delete(k)
  };

  try {
    const txs = Array.from({ length: 450 }, (_, i) => ({
      id: `tx-${i}`,
      amount: 10,
      created_at: '2026-12-01T00:00:00Z'
    }));
    txs.push({ id: 'temp-backdated', amount: 999, pendingSync: true, created_at: '2025-01-01T00:00:00Z' });

    writeHotCachedWorkspace({ userId: 'u1', transactions: txs });
    const cached = readHotCachedWorkspace();
    assert.equal(cached.transactions.length, 401);
    assert.ok(cached.transactions.some((tx) => tx.id === 'temp-backdated'));

    // QuotaExceededError retries with 100 rows + pendingSync
    failOnceOnLarge = true;
    writeHotCachedWorkspace({ userId: 'u1', transactions: txs });
    const shrunk = readHotCachedWorkspace();
    assert.equal(shrunk.transactions.length, 101);
    assert.ok(shrunk.transactions.some((tx) => tx.id === 'temp-backdated'));
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('regression: roundForCurrency and roundMoney handle 0/2/3 decimals, negatives, and -0', () => {
  assert.equal(roundForCurrency(1.2345, 'KWD'), 1.235);
  assert.equal(roundForCurrency(-1.2345, 'KWD'), -1.235);
  assert.equal(Object.is(roundForCurrency(-0.0001, 'KWD'), 0), true);

  assert.equal(roundForCurrency(199.6, 'JPY'), 200);
  assert.equal(roundForCurrency(-199.5, 'JPY'), -200);
  assert.equal(Object.is(roundForCurrency(-0.4, 'JPY'), 0), true);

  assert.equal(roundMoney(10.005, 2), 10.01);
  assert.equal(roundMoney(-10.005, 2), -10.01);
  assert.equal(Object.is(roundMoney(-0.001, 2), 0), true);
});

test('regression: 3-decimal KWD and 0-decimal JPY precision across ledger, splits, and analytics', () => {
  const kwdExpenseDelta = walletChanges({
    type: 'expense',
    wallet_id: 'kwd-1',
    amount: 12.345
  });
  assert.deepEqual(kwdExpenseDelta, [['kwd-1', -12.345]]);

  const fxTransferDelta = walletChanges({
    type: 'transfer',
    wallet_id: 'kwd-1',
    to_wallet_id: 'inr-1',
    amount: 1.234,
    to_amount: 345.67
  });
  assert.deepEqual(fxTransferDelta, [
    ['kwd-1', -1.234],
    ['inr-1', 345.67]
  ]);

  const updatedWallets = applyChanges(
    [{ id: 'kwd-1', balance: 100.5 }],
    new Map(kwdExpenseDelta)
  );
  assert.equal(updatedWallets[0].balance, 88.155);

  const pendingResult = withPendingEntries(
    [{ id: 'kwd-1', balance: 100.5 }],
    [],
    [
      {
        action: 'insert_tx',
        tempId: 'temp-1',
        payload: {
          id: 'tx-pending-kwd',
          type: 'expense',
          wallet_id: 'kwd-1',
          amount: 1.235,
          created_at: '2026-03-01T10:00:00Z'
        }
      }
    ]
  );
  assert.equal(pendingResult.wallets[0].balance, 99.265);
  assert.equal(pendingResult.transactions.length, 1);

  assert.deepEqual(
    computeSplitShareFromPreset(10.555, { enabled: true, mode: 'fraction', divisor: 2 }, 'KWD'),
    { isSplit: true, myShare: 5.278, owed: 5.277, invalid: false }
  );
  assert.deepEqual(
    computeSplitShareFromPreset(1001, { enabled: true, mode: 'fraction', divisor: 2 }, 'JPY'),
    { isSplit: true, myShare: 501, owed: 500, invalid: false }
  );

  const categories = [{ id: 'c-food', name: 'Food', type: 'expense', icon: '🍔', monthly_budget: 200 }];
  const wallets = [{ id: 'kwd-1', name: 'KWD Cash', currency: 'KWD', balance: 100 }];
  const kwdSplitTx = {
    id: 'tx-kwd-split',
    type: 'expense',
    wallet_id: 'kwd-1',
    category_id: 'c-food',
    amount: 10.555,
    my_share: 5.278,
    note: 'Dinner [with:Sam]',
    created_at: '2026-12-01T12:00:00Z'
  };

  const splitSummary = computeSplitSummary([kwdSplitTx], wallets, 'INR');
  assert.equal(splitSummary.splitInfoById.get('tx-kwd-split')?.pendingOwed, 5.277);
  const sam = splitSummary.personBalances.find((p) => p.key === 'sam');
  assert.equal(sam?.pendingByCurrency.find((c) => c.currency === 'KWD')?.pendingOwed, 5.277);

  const analytics = computeAnalytics({
    transactions: [kwdSplitTx],
    categories,
    wallets,
    analyticsRange: 'custom',
    customStartDate: '2026-12-01',
    customEndDate: '2026-12-02',
    currencyFilter: 'KWD',
    homeCurrency: 'INR',
    fxRates: DEFAULT_RATES_USD,
    resolveTxCategory: (tx) => ({ category: categories[0], cleanNote: tx.note || '' })
  });
  assert.equal(analytics.totalExpense, 5.278);
  assert.equal(analytics.owedCreatedInPeriod, 5.277);
});

test('regression: index.css excludes non-source artifacts from Tailwind v4 content scanning', () => {
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  assert.ok(css.includes('@source not "../repomix-output.xml";'));
  assert.ok(css.includes('@source not "../.tmp.driveupload";'));
});

test('regression: supabaseClient guards missing or invalid env vars without throwing synchronously', () => {
  const missing = createConfiguredSupabaseClient('', '');
  assert.equal(missing.client, null);
  assert.ok(missing.error.includes('VITE_SUPABASE_URL'));
  assert.ok(missing.error.includes('VITE_SUPABASE_ANON_KEY'));

  const badUrl = createConfiguredSupabaseClient('not-a-url', 'anon-key');
  assert.equal(badUrl.client, null);
  assert.ok(badUrl.error.includes('VITE_SUPABASE_URL'));

  const valid = createConfiguredSupabaseClient('https://example.supabase.co', 'anon-key');
  assert.ok(valid.client);
  assert.equal(valid.error, '');
});

test('regression: vercel.json CSP matches index.html inline boot script hash and migration 007 locks down RPCs & O(1) sync', () => {
  const vercelCfg = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const rootHeaders = vercelCfg.headers.find((h) => h.source === '/(.*)')?.headers || [];
  const cspHeader = rootHeaders.find((h) => h.key === 'Content-Security-Policy')?.value || '';
  assert.ok(cspHeader.includes("default-src 'self'"));
  assert.ok(cspHeader.includes('https://*.supabase.co'));

  const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const scriptMatch = indexHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'Expected inline boot script in index.html');
  const lfHash = createHash('sha256').update(scriptMatch[1].replace(/\r\n/g, '\n'), 'utf8').digest('base64');
  assert.ok(
    cspHeader.includes(`'sha256-${lfHash}'`),
    `Expected CSP script-src to include sha256-${lfHash}`
  );

  const swHeader = vercelCfg.headers.find((h) => h.source === '/sw.js')?.headers || [];
  assert.ok(
    swHeader.some((h) => h.key === 'Content-Type' && h.value.includes('application/javascript')),
    'Expected /sw.js header to serve application/javascript'
  );
  const catchAllRewrite = (vercelCfg.rewrites || []).find((r) => r.destination === '/index.html')?.source || '';
  assert.ok(catchAllRewrite.includes('sw\\.js'), 'Expected SPA rewrite to exclude /sw.js');

  const viteConfigText = readFileSync(new URL('../vite.config.js', import.meta.url), 'utf8');
  assert.ok(viteConfigText.includes('sw\\.js'), 'Expected Workbox navigateFallbackDenylist to exclude /sw.js');

  const mig000 = readFileSync(new URL('../supabase/migrations/000_baseline_schema_reference.sql', import.meta.url), 'utf8');
  assert.ok(mig000.includes("to_regprocedure('public.keep_alive_ping()')"));
  assert.ok(mig000.includes("to_regprocedure('public.shortcut_get_meta(text)')"));

  const mig007 = readFileSync(new URL('../supabase/migrations/007_security_and_sync_hardening.sql', import.meta.url), 'utf8');
  assert.ok(mig007.includes('revoke execute on function public.shortcut_get_meta(text)'));
  assert.ok(mig007.includes('to service_role'));
  assert.ok(mig007.includes('user_sync_state'));
  assert.ok(mig007.includes('grant select, insert, update on table public.user_sync_state to authenticated'));
  assert.ok(mig007.includes("p.prosrc ~* '\\mwallets\\M'"));
  assert.ok(mig007.includes('order by id'));
  assert.ok(mig007.includes('for update'));
  assert.ok(!mig007.includes('hashtext('), 'O(1) get_workspace_sync_digest must not full-scan hashtext transactions');

  const mig008 = readFileSync(new URL('../supabase/migrations/008_user_sync_state_grants.sql', import.meta.url), 'utf8');
  assert.ok(mig008.includes('grant select, insert, update on table public.user_sync_state to authenticated'));
  assert.ok(mig008.includes('grant execute on function public.get_workspace_sync_digest() to authenticated, service_role'));

  const mig009 = readFileSync(new URL('../supabase/migrations/009_fix_legacy_trigger_detection.sql', import.meta.url), 'utf8');
  assert.ok(mig009.includes('_velo_has_legacy_balance_trigger'));
  assert.ok(mig009.includes("p.prosrc ~* '\\mwallets\\M'"));
  assert.ok(mig009.includes("t.tgname <> 'trg_velo_transactions_sync_state'"));

  const mig010 = readFileSync(new URL('../supabase/migrations/010_ledger_and_shortcut_hardening.sql', import.meta.url), 'utf8');
  assert.ok(mig010.includes('_velo_has_legacy_balance_trigger('));
  assert.ok(mig010.includes('(t.tgtype & 4) <> 0'));
  assert.ok(mig010.includes('(t.tgtype & 16) <> 0'));
  assert.ok(mig010.includes('(t.tgtype & 8) <> 0'));
  assert.ok(mig010.includes('drop function if exists public.shortcut_quick_log(text, numeric, text, text, text, text)'));
  assert.ok(mig010.includes('shortcut_quick_log'));
  assert.ok(mig010.includes("public._velo_has_legacy_balance_trigger('INSERT')"));
  assert.ok(mig010.includes('Transfer requires two distinct wallets'));
  assert.ok(mig010.includes('grant execute on function public.ledger_commit_transaction(jsonb) to authenticated, service_role'));

  const combinedSql = readFileSync(new URL('../supabase/all_migrations.sql', import.meta.url), 'utf8');
  assert.ok(combinedSql.includes('create table if not exists public.user_sync_state'));
  assert.ok(combinedSql.includes('drop function if exists public.shortcut_get_meta(text)'));
  assert.ok(combinedSql.includes('drop function if exists public.shortcut_quick_log(text, numeric, text, text, text, text)'));
  assert.ok(combinedSql.includes("public._velo_has_legacy_balance_trigger('INSERT')"));
  assert.ok(combinedSql.includes('revoke all on function %s from public, anon, authenticated'));
  assert.ok(combinedSql.includes('grant execute on function %s to service_role'));
  assert.ok(combinedSql.includes('grant execute on function public.get_workspace_sync_digest() to authenticated, service_role'));
  assert.ok(combinedSql.includes('grant execute on function public.ledger_commit_transaction(jsonb) to authenticated, service_role'));
  assert.ok(combinedSql.includes('Transfer requires two distinct wallets'));
});

test('regression: lightweight period pulse, context splitting, modular hooks, and sync/group currency guards', () => {
  const nowIso = new Date().toISOString();
  const categories = [{ id: 'c-food', name: 'Food', type: 'expense', icon: 'utensils' }];
  const wallets = [{ id: 'w-kwd', name: 'KWD Wallet', currency: 'KWD', balance: 50 }];
  const txs = [
    {
      id: 'tx-kwd-1',
      type: 'expense',
      wallet_id: 'w-kwd',
      category_id: 'c-food',
      amount: 10.555,
      my_share: 5.278,
      note: 'Lunch [with:Sam]',
      created_at: nowIso
    }
  ];

  const full = computeAnalytics({
    transactions: txs,
    categories,
    wallets,
    analyticsRange: 'month',
    homeCurrency: 'KWD',
    currencyFilter: 'KWD',
    resolveTxCategory: (tx) => ({ category: categories[0], cleanNote: tx.note })
  });
  const pulse = computePeriodPulseSummary({
    transactions: txs,
    wallets,
    analyticsRange: 'month',
    homeCurrency: 'KWD',
    currencyFilter: 'KWD'
  });
  const monthCatTotals = computeCurrentMonthCatTotals({
    transactions: txs,
    wallets,
    resolveTxCategory: (tx) => ({ category: categories[0], cleanNote: tx.note }),
    homeCurrency: 'KWD'
  });

  assert.equal(pulse.activeCurrency, full.activeCurrency);
  assert.equal(pulse.windowLabel, full.windowLabel);
  assert.equal(pulse.totalExpense, full.totalExpense);
  assert.equal(pulse.dailyAvgExpense, full.dailyAvgExpense);
  assert.deepEqual(monthCatTotals, full.homeMonthCatTotals);

  // Structural verification of context splitting, deferred analytics, modular hooks, netSpend & shortcut reconciliation guards
  const workspaceContextsSrc = readFileSync(new URL('../src/context/workspaceContexts.js', import.meta.url), 'utf8');
  assert.ok(workspaceContextsSrc.includes('KeypadStateContext'));
  assert.ok(workspaceContextsSrc.includes('LedgerStateContext'));
  assert.ok(workspaceContextsSrc.includes('UiStateContext'));

  const providerSrc = readFileSync(new URL('../src/context/WorkspaceProvider.jsx', import.meta.url), 'utf8');
  assert.ok(!providerSrc.includes('computeAnalytics('), 'computeAnalytics must not run eagerly inside WorkspaceProvider');
  assert.ok(providerSrc.includes('_netMap.has(rest.fallbackCurrency)'), 'groupedTransactions netSpend must not mix currencies');

  const insightsSrc = readFileSync(new URL('../src/components/InsightsTab.jsx', import.meta.url), 'utf8');
  assert.ok(insightsSrc.includes('computeAnalytics('));

  const workspaceDataSrc = readFileSync(new URL('../src/hooks/useWorkspaceData.js', import.meta.url), 'utf8');
  assert.ok(workspaceDataSrc.includes('getPendingEntitySets(readUserOutbox(uid))'));
  assert.ok(workspaceDataSrc.includes('withUserLedgerLock'));

  readFileSync(new URL('../src/hooks/useKeypadState.js', import.meta.url), 'utf8');
  readFileSync(new URL('../src/hooks/useSplitActions.js', import.meta.url), 'utf8');
  readFileSync(new URL('../src/hooks/useEntityCrud.js', import.meta.url), 'utf8');

  const nonKeypadUiFiles = [
    '../src/App.jsx',
    '../src/components/AccountsTab.jsx',
    '../src/components/InsightsTab.jsx',
    '../src/components/SettingsTab.jsx',
    '../src/components/ThemesTab.jsx',
    '../src/components/Modals.jsx',
    '../src/components/StatementModal.jsx'
  ];
  for (const relPath of nonKeypadUiFiles) {
    const src = readFileSync(new URL(relPath, import.meta.url), 'utf8');
    assert.ok(!src.includes('useWorkspaceState'), `${relPath} must not subscribe to useWorkspaceState()`);
    assert.ok(!src.includes('useKeypadContext'), `${relPath} must not subscribe to useKeypadContext()`);
  }

  // Brand logo invariant: keep Tolv mark coloured across UI component, iOS touch clip, privacy page, and statements
  const controlsSrc = readFileSync(new URL('../src/components/Controls.jsx', import.meta.url), 'utf8');
  const brandLogoMatch = controlsSrc.match(/export function BrandLogo[\s\S]*?<\/svg>/);
  assert.ok(brandLogoMatch, 'Expected BrandLogo SVG component in Controls.jsx');
  const indexHtmlSrc = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const privacyHtmlSrc = readFileSync(new URL('../public/privacy.html', import.meta.url), 'utf8');
  const statementSrc = readFileSync(new URL('../src/statement.js', import.meta.url), 'utf8');
  for (const [label, src] of [
    ['Controls BrandLogo', brandLogoMatch[0]],
    ['index.html touch icon', indexHtmlSrc],
    ['public/privacy.html logo', privacyHtmlSrc],
    ['statement.js logo', statementSrc]
  ]) {
    assert.ok(
      src.includes('#38BDF8') && src.includes('#34D399') && src.includes('#C4F042'),
      `${label} must preserve full-color Tolv brand palette`
    );
  }
});

test('findMatchingCategoryObj disambiguates duplicate names like Other by transaction type', () => {
  const categories = [
    { id: 'c-other-exp', name: 'Other', type: 'expense', icon: 'tag' },
    { id: 'c-food', name: 'Food', type: 'expense', icon: 'utensils' },
    { id: 'c-money-in', name: 'Money In', type: 'income', icon: 'wallet' },
    { id: 'c-other-inc', name: 'Other', type: 'income', icon: 'circle-dollar-sign' }
  ];
  assert.equal(findMatchingCategoryObj('Other', categories, 'expense')?.id, 'c-other-exp');
  assert.equal(findMatchingCategoryObj('Other', categories, 'income')?.id, 'c-other-inc');
  assert.equal(findMatchingCategoryObj('Other', categories)?.id, 'c-other-exp');
  assert.equal(findMatchingCategoryObj('Food', categories, 'expense')?.id, 'c-food');
  assert.equal(findMatchingCategoryObj('Money In', categories, 'income')?.id, 'c-money-in');
});