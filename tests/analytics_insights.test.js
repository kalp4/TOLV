import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAnalytics, formatPeriodDateSpan } from '../src/analytics.js';

function isoDaysAgo(daysAgo, hour = 12) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

test('computeAnalytics reconstructs exact balanceTrajectory across splits, settlements, and cross-currency transfers', () => {
  const wallets = [
    { id: 'w-inr', name: 'Bank', currency: 'INR', balance: 15000 },
    { id: 'w-usd', name: 'USD', currency: 'USD', balance: 500 }
  ];
  const categories = [
    { id: 'c-food', name: 'Food', type: 'expense', icon: '🍔' },
    { id: 'c-sal', name: 'Salary', type: 'income', icon: '💰' }
  ];

  // Current INR balance = 15000.
  // Transactions inside 30D window:
  // - 10d ago: +5000 salary (INR)
  // - 5d ago: -1000 split dinner (my_share=500, gross outflow=1000 from wallet)
  // - 3d ago: +500 split payback settlement (INR)
  // - 2d ago: transfer 2000 INR -> USD [recv:24] (-2000 from INR balance)
  // Net INR delta inside 30D = +5000 - 1000 + 500 - 2000 = +2500 -> Start balance = 12500.
  const txs = [
    { id: 't1', type: 'income', wallet_id: 'w-inr', category_id: 'c-sal', amount: 5000, created_at: isoDaysAgo(10) },
    {
      id: 't2',
      type: 'expense',
      wallet_id: 'w-inr',
      category_id: 'c-food',
      amount: 1000,
      my_share: 500,
      note: 'Dinner [with:Sam]',
      created_at: isoDaysAgo(5)
    },
    { id: 't3', type: 'income', wallet_id: 'w-inr', amount: 500, split_parent_id: 't2', created_at: isoDaysAgo(3) },
    {
      id: 't4',
      type: 'transfer',
      wallet_id: 'w-inr',
      to_wallet_id: 'w-usd',
      amount: 2000,
      to_amount: 24,
      note: 'FX [recv:24]',
      created_at: isoDaysAgo(2)
    }
  ];

  const inrRes = computeAnalytics({
    transactions: txs,
    categories,
    wallets,
    analyticsRange: '30d',
    currencyFilter: 'INR',
    homeCurrency: 'INR',
    resolveTxCategory: (tx) => ({
      category: categories.find((c) => c.id === tx.category_id) || null,
      cleanNote: tx.note || ''
    })
  });

  assert.equal(inrRes.balanceTrajectory.endBalance, 15000);
  assert.equal(inrRes.balanceTrajectory.startBalance, 12500);
  assert.equal(inrRes.balanceTrajectory.change, 2500);
  assert.equal(inrRes.balanceTrajectory.changePct, 20);
  assert.ok(inrRes.balanceTrajectory.points.length >= 2);
  assert.equal(inrRes.balanceTrajectory.points[0].balance, 12500);
  assert.equal(inrRes.balanceTrajectory.points.at(-1).balance, 15000);

  // Inspecting USD currency shows +24 FX credit cleanly isolated from INR.
  const usdRes = computeAnalytics({
    transactions: txs,
    categories,
    wallets,
    analyticsRange: '30d',
    currencyFilter: 'USD',
    homeCurrency: 'INR',
    resolveTxCategory: (tx) => ({ category: null, cleanNote: tx.note || '' })
  });
  assert.equal(usdRes.balanceTrajectory.endBalance, 500);
  assert.equal(usdRes.balanceTrajectory.startBalance, 476);
  assert.equal(usdRes.balanceTrajectory.change, 24);
});

test('computeAnalytics detects monthly and weekly recurring expenses while filtering irregular spikes', () => {
  const wallets = [{ id: 'w1', name: 'Card', currency: 'INR', balance: 20000 }];
  const categories = [
    { id: 'c-sub', name: 'Bills', type: 'expense', icon: '⚡' },
    { id: 'c-food', name: 'Food', type: 'expense', icon: '🍔' }
  ];

  const txs = [
    // True Monthly recurring: Spotify ₹119 every ~30 days (most recent 4 days ago)
    { id: 's1', type: 'expense', wallet_id: 'w1', category_id: 'c-sub', amount: 119, note: 'Spotify', created_at: isoDaysAgo(64) },
    { id: 's2', type: 'expense', wallet_id: 'w1', category_id: 'c-sub', amount: 119, note: 'Spotify', created_at: isoDaysAgo(34) },
    { id: 's3', type: 'expense', wallet_id: 'w1', category_id: 'c-sub', amount: 119, note: 'Spotify', created_at: isoDaysAgo(4) },
    // True Weekly recurring: Coffee ₹200 every 7 days
    { id: 'w_1', type: 'expense', wallet_id: 'w1', category_id: 'c-food', amount: 200, note: 'Matcha Club', created_at: isoDaysAgo(16) },
    { id: 'w_2', type: 'expense', wallet_id: 'w1', category_id: 'c-food', amount: 200, note: 'Matcha Club', created_at: isoDaysAgo(9) },
    { id: 'w_3', type: 'expense', wallet_id: 'w1', category_id: 'c-food', amount: 200, note: 'Matcha Club', created_at: isoDaysAgo(2) },
    // Noisy irregular expenses with huge amount swings (₹50 vs ₹2500) must NOT be flagged
    { id: 'n1', type: 'expense', wallet_id: 'w1', category_id: 'c-food', amount: 50, note: 'Cafe', created_at: isoDaysAgo(35) },
    { id: 'n2', type: 'expense', wallet_id: 'w1', category_id: 'c-food', amount: 2500, note: 'Cafe', created_at: isoDaysAgo(5) }
  ];

  const res = computeAnalytics({
    transactions: txs,
    categories,
    wallets,
    analyticsRange: '30d',
    currencyFilter: 'INR',
    homeCurrency: 'INR',
    resolveTxCategory: (tx) => ({
      category: categories.find((c) => c.id === tx.category_id) || null,
      cleanNote: tx.note || ''
    })
  });

  assert.equal(res.recurringSummary.count, 2);
  const spotify = res.recurringSummary.items.find((i) => i.name === 'Spotify');
  const matcha = res.recurringSummary.items.find((i) => i.name === 'Matcha Club');
  assert.equal(spotify?.cadence, 'Monthly');
  assert.equal(spotify?.monthlyEquivalent, 119);
  assert.equal(matcha?.cadence, 'Weekly');
  assert.equal(matcha?.monthlyEquivalent, 866);
  assert.equal(res.recurringSummary.monthlyCommittedTotal, 985);
});

test('computeAnalytics computes balanced Sankey cash flow, dual In/Out trend bars, and category movers', () => {
  const wallets = [{ id: 'w1', name: 'Bank', currency: 'INR', balance: 10000 }];
  const categories = [
    { id: 'c-sal', name: 'Salary', type: 'income', icon: '💰' },
    { id: 'c-food', name: 'Food', type: 'expense', icon: '🍔' },
    { id: 'c-shop', name: 'Shopping', type: 'expense', icon: '🛍️' }
  ];

  // Current 7D: Income 5000, Food 1200 (up from 400 prev), Shopping 300 (down from 900 prev) -> Net +3500
  const txs = [
    { id: 'c1', type: 'income', wallet_id: 'w1', category_id: 'c-sal', amount: 5000, created_at: isoDaysAgo(1) },
    { id: 'c2', type: 'expense', wallet_id: 'w1', category_id: 'c-food', amount: 1200, created_at: isoDaysAgo(1) },
    { id: 'c3', type: 'expense', wallet_id: 'w1', category_id: 'c-shop', amount: 300, created_at: isoDaysAgo(2) },
    { id: 'p1', type: 'expense', wallet_id: 'w1', category_id: 'c-food', amount: 400, created_at: isoDaysAgo(9) },
    { id: 'p2', type: 'expense', wallet_id: 'w1', category_id: 'c-shop', amount: 900, created_at: isoDaysAgo(10) }
  ];

  const res = computeAnalytics({
    transactions: txs,
    categories,
    wallets,
    analyticsRange: 'week',
    currencyFilter: 'INR',
    homeCurrency: 'INR',
    resolveTxCategory: (tx) => ({
      category: categories.find((c) => c.id === tx.category_id) || null,
      cleanNote: ''
    })
  });

  // Sankey conserves pool: sources sum === targets sum === pool (5000)
  assert.equal(res.cashFlowSankey.pool, 5000);
  assert.equal(res.cashFlowSankey.surplus, 3500);
  const srcSum = res.cashFlowSankey.sources.reduce((s, n) => s + n.amount, 0);
  const tgtSum = res.cashFlowSankey.targets.reduce((s, n) => s + n.amount, 0);
  assert.equal(srcSum, 5000);
  assert.equal(tgtSum, 5000);

  // Dual trend bars match period sums
  assert.equal(res.dualTrendBars.length, 7);
  const sumDualIn = res.dualTrendBars.reduce((s, b) => s + b.income, 0);
  const sumDualOut = res.dualTrendBars.reduce((s, b) => s + b.spend, 0);
  assert.equal(sumDualIn, 5000);
  assert.equal(sumDualOut, 1500);

  // Movers rank surges and drops accurately
  assert.equal(res.categoryMovers.surges[0].id, 'c-food');
  assert.equal(res.categoryMovers.surges[0].deltaAmount, 800);
  assert.equal(res.categoryMovers.drops[0].id, 'c-shop');
  assert.equal(res.categoryMovers.drops[0].deltaAmount, -600);
});

test('computeAnalytics preserves 3-decimal KWD precision across secondary metrics, averages, and series', () => {
  const now = new Date();
  const daysAgoIso = (daysAgo, hour = 12) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, 0, 0, 0);
    return d.toISOString();
  };
  const wallets = [{ id: 'w-kwd', name: 'KWD Bank', currency: 'KWD', balance: 100.5 }];
  const categories = [{ id: 'c-food', name: 'Food', type: 'expense', icon: '🍔' }];
  const txs = [
    { id: 'k1', type: 'expense', wallet_id: 'w-kwd', category_id: 'c-food', amount: 1.235, note: 'Coffee', created_at: daysAgoIso(2, 10) },
    { id: 'k2', type: 'expense', wallet_id: 'w-kwd', category_id: 'c-food', amount: 2.345, note: 'Coffee', created_at: daysAgoIso(2, 15) },
    { id: 'k3', type: 'expense', wallet_id: 'w-kwd', category_id: 'c-food', amount: 0.415, note: 'Water', created_at: daysAgoIso(1, 11) }
  ];

  const res = computeAnalytics({
    transactions: txs,
    categories,
    wallets,
    analyticsRange: 'week',
    currencyFilter: 'KWD',
    homeCurrency: 'INR',
    now,
    resolveTxCategory: (tx) => ({
      category: categories.find((c) => c.id === tx.category_id) || null,
      cleanNote: tx.note || ''
    })
  });

  // Total = 1.235 + 2.345 + 0.415 = 3.995
  assert.equal(res.totalExpense, 3.995);
  assert.equal(res.avgTicket, 1.332);
  assert.equal(res.medianTicket, 1.235);
  assert.equal(res.p90Ticket, 2.345);
  assert.equal(res.peakSingleDay.amount, 3.58);
  assert.equal(res.categoryBreakdown[0].avgTicket, 1.332);
  assert.equal(res.topMerchants.find((m) => m.name === 'Coffee')?.amount, 3.58);
  assert.equal(res.topMerchants.find((m) => m.name === 'Coffee')?.avgTicket, 1.79);

  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  assert.equal(res.projectedMonthSpend, Math.round(((3.995 / 7) * daysInMonth) * 1000) / 1000);

  const trendSum = Math.round(res.trendBars.reduce((s, b) => s + b.amount, 0) * 1000) / 1000;
  assert.equal(trendSum, 3.995);
  assert.equal(res.paceSeries.at(-1).currentCum, 3.995);
  assert.equal(res.sourceBreakdown.app.amount, 3.995);
});

test('computeAnalytics reports accurate All Time dataSpanDays and period bounds per currency and when empty', () => {
  const fixedNow = new Date(2026, 11, 16, 15, 30, 0, 0); // Dec 16, 2026
  const isoLocal = (year, monthIndex, day, hour = 12) => new Date(year, monthIndex, day, hour, 0, 0, 0).toISOString();

  const wallets = [
    { id: 'w-inr', name: 'Bank', currency: 'INR', balance: 10000 },
    { id: 'w-usd', name: 'USD Card', currency: 'USD', balance: 300 }
  ];
  const categories = [{ id: 'c-food', name: 'Food', type: 'expense', icon: '🍔' }];
  const resolveTxCategory = (tx) => ({
    category: categories.find((c) => c.id === tx.category_id) || null,
    cleanNote: tx.note || ''
  });

  // 1. Empty All Time reports dataSpanDays = 0 while preserving effectiveDays = 1 for safe math
  const emptyAll = computeAnalytics({
    transactions: [],
    categories,
    wallets,
    analyticsRange: 'all',
    currencyFilter: 'INR',
    homeCurrency: 'INR',
    now: fixedNow,
    resolveTxCategory
  });
  assert.equal(emptyAll.windowLabel, 'All Time');
  assert.equal(emptyAll.dataSpanDays, 0);
  assert.equal(emptyAll.effectiveDays, 1);
  assert.equal(emptyAll.periodStartAt, null);
  assert.equal(emptyAll.periodEndAt, null);
  assert.equal(formatPeriodDateSpan(emptyAll.periodStartAt, emptyAll.periodEndAt), '');

  // 2. Single entry today reports dataSpanDays = 1 and single-day label
  const todayOnly = computeAnalytics({
    transactions: [
      { id: 't-today', type: 'expense', wallet_id: 'w-inr', category_id: 'c-food', amount: 250, created_at: isoLocal(2026, 11, 16, 10) }
    ],
    categories,
    wallets,
    analyticsRange: 'all',
    currencyFilter: 'INR',
    homeCurrency: 'INR',
    now: fixedNow,
    resolveTxCategory
  });
  assert.equal(todayOnly.dataSpanDays, 1);
  assert.equal(todayOnly.effectiveDays, 1);
  assert.equal(formatPeriodDateSpan(todayOnly.periodStartAt, todayOnly.periodEndAt), 'Dec 16, 2026');

  // 3. Multi-day and multi-currency history reports per-currency span up to today
  const mixedTxs = [
    // Earliest INR is Dec 2 -> Dec 16 inclusive = 15 days
    { id: 'i1', type: 'expense', wallet_id: 'w-inr', category_id: 'c-food', amount: 500, created_at: isoLocal(2026, 11, 2, 9) },
    { id: 'i2', type: 'expense', wallet_id: 'w-inr', category_id: 'c-food', amount: 300, created_at: isoLocal(2026, 11, 10, 14) },
    // Earliest USD is Dec 13 -> Dec 16 inclusive = 4 days
    { id: 'u1', type: 'expense', wallet_id: 'w-usd', category_id: 'c-food', amount: 12, created_at: isoLocal(2026, 11, 13, 11) }
  ];

  const inrAll = computeAnalytics({
    transactions: mixedTxs,
    categories,
    wallets,
    analyticsRange: 'all',
    currencyFilter: 'INR',
    homeCurrency: 'INR',
    now: fixedNow,
    resolveTxCategory
  });
  assert.equal(inrAll.dataSpanDays, 15);
  assert.equal(inrAll.effectiveDays, 15);
  assert.equal(formatPeriodDateSpan(inrAll.periodStartAt, inrAll.periodEndAt), 'Dec 2 – Dec 16, 2026');

  const usdAll = computeAnalytics({
    transactions: mixedTxs,
    categories,
    wallets,
    analyticsRange: 'all',
    currencyFilter: 'USD',
    homeCurrency: 'INR',
    now: fixedNow,
    resolveTxCategory
  });
  assert.equal(usdAll.dataSpanDays, 4);
  assert.equal(usdAll.effectiveDays, 4);
  assert.equal(formatPeriodDateSpan(usdAll.periodStartAt, usdAll.periodEndAt), 'Dec 13 – Dec 16, 2026');

  // 4. Cross-year date span keeps year on both ends
  const crossYearRes = computeAnalytics({
    transactions: [
      { id: 'cy1', type: 'income', wallet_id: 'w-inr', amount: 1000, created_at: isoLocal(2025, 10, 5, 12) }
    ],
    categories,
    wallets,
    analyticsRange: 'all',
    currencyFilter: 'INR',
    homeCurrency: 'INR',
    now: fixedNow,
    resolveTxCategory
  });
  assert.equal(
    formatPeriodDateSpan(crossYearRes.periodStartAt, crossYearRes.periodEndAt),
    'Nov 5, 2025 – Dec 16, 2026'
  );
  assert.ok(crossYearRes.dataSpanDays > 365);
});
