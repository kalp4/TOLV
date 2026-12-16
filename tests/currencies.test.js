import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CURRENCIES,
  DEFAULT_RATES_USD,
  UN_CURRENCY_CODES,
  buildCloudCurrencyPayload,
  convertCurrencyAmount,
  enrichAccountsWithCurrency,
  filterUnRates,
  formatCurrencyAmount,
  getAllCurrencies,
  getCurrencyMeta,
  getExchangeRate,
  isSupportedCurrencyCode,
  loadCachedFxRates,
  mergeCloudCurrencyPayload,
  normalizeCurrencyCode,
  saveCachedFxRates,
  searchCurrencies
} from '../src/currencies.js';
import {
  computeAnalytics,
  formatTransferNote,
  getTransferReceiveAmount,
  parseNoteTags,
  parseTransferReceiveTag
} from '../src/analytics.js';

test('normalizes currency codes, converts via USD pivot, and formats native amounts cleanly', () => {
  assert.equal(normalizeCurrencyCode(' usd '), 'USD');
  assert.equal(normalizeCurrencyCode('invalid'), 'INR');

  const rate = getExchangeRate('USD', 'INR', DEFAULT_RATES_USD);
  assert.ok(rate > 50);

  const converted = convertCurrencyAmount(100, 'USD', 'INR', DEFAULT_RATES_USD);
  assert.equal(Math.round(converted), Math.round(100 * rate));
  assert.equal(convertCurrencyAmount(250, 'EUR', 'EUR', DEFAULT_RATES_USD), 250);

  assert.equal(formatCurrencyAmount(1250.5, 'USD'), '$1,250.5');
  assert.equal(formatCurrencyAmount(1250.5, 'USD', { minimumFractionDigits: 2 }), '$1,250.50');
  assert.equal(formatCurrencyAmount(1500, 'JPY'), '¥1,500');
  assert.equal(formatCurrencyAmount(42, 'EUR', { showCode: true }), '€42 EUR');
});

test('enriches wallets with resolved currency and merges cloud currency preferences by updatedAt', () => {
  const enriched = enrichAccountsWithCurrency(
    [
      { id: 'w-inr', name: 'UPI', balance: 5000 },
      { id: 'w-usd', name: 'Wise USD', balance: 300, currency: 'usd' }
    ],
    { 'w-inr': 'INR', 'w-usd': 'EUR' },
    'INR'
  );
  // Explicit DB currency takes priority when present; fallback comes from map or homeCurrency.
  assert.equal(enriched[0].currency, 'INR');
  assert.equal(enriched[1].currency, 'USD');

  const olderLocal = { homeCurrency: 'INR', walletCurrencies: { 'w-1': 'USD' }, updatedAt: 1000 };
  const newerCloud = buildCloudCurrencyPayload({
    homeCurrency: 'EUR',
    walletCurrencies: { 'w-1': 'GBP', 'w-2': 'JPY' },
    updatedAt: 2000
  });
  const mergedCloudWins = mergeCloudCurrencyPayload(olderLocal, newerCloud);
  assert.equal(mergedCloudWins.homeCurrency, 'EUR');
  assert.equal(mergedCloudWins.walletCurrencies['w-2'], 'JPY');
});

test('parses and formats cross-currency transfer receive tags cleanly alongside split/category tags', () => {
  const noted = formatTransferNote('Wise FX [cat:FX] [with:Sam]', 8450);
  assert.deepEqual(parseTransferReceiveTag(noted), {
    cleanNote: 'Wise FX [cat:FX] [with:Sam]',
    receiveAmount: 8450
  });
  const parsed = parseNoteTags(noted);
  assert.equal(parsed.receiveAmount, 8450);
  assert.equal(parsed.cleanNote, 'Wise FX');
  assert.equal(parsed.tagCategoryName, 'FX');
  assert.equal(parsed.splitWith, 'Sam');

  assert.equal(
    getTransferReceiveAmount({ type: 'transfer', amount: 100, to_amount: 8600, note: noted }),
    8600
  );
  assert.equal(
    getTransferReceiveAmount({ type: 'transfer', amount: 100, note: noted }),
    8450
  );
  assert.equal(
    getTransferReceiveAmount({ type: 'transfer', amount: 100, note: 'Same currency transfer' }),
    100
  );
});

test('computeAnalytics isolates metrics per currencyFilter while surfacing availableCurrencies for home summary', () => {
  const nowIso = new Date().toISOString();
  const categories = [
    { id: 'c-food', name: 'Food', type: 'expense', icon: '🍔', monthly_budget: 5000 },
    { id: 'c-sal', name: 'Salary', type: 'income', icon: '💰', monthly_budget: null }
  ];
  const wallets = [
    { id: 'w-inr', name: 'UPI', balance: 10000, currency: 'INR' },
    { id: 'w-usd', name: 'Wise USD', balance: 200, currency: 'USD' }
  ];
  const txs = [
    { id: 'tx-1', type: 'expense', wallet_id: 'w-inr', category_id: 'c-food', amount: 1500, note: 'Tiffin', created_at: nowIso },
    { id: 'tx-2', type: 'expense', wallet_id: 'w-usd', category_id: 'c-food', amount: 50, note: 'Cloud GPU', created_at: nowIso },
    { id: 'tx-3', type: 'income', wallet_id: 'w-usd', category_id: 'c-sal', amount: 500, created_at: nowIso },
    { id: 'tx-4', type: 'transfer', wallet_id: 'w-usd', to_wallet_id: 'w-inr', amount: 100, note: 'FX [recv:8500]', created_at: nowIso }
  ];

  const inrView = computeAnalytics({
    transactions: txs,
    categories,
    wallets,
    analyticsRange: 'month',
    currencyFilter: 'INR',
    homeCurrency: 'INR',
    resolveTxCategory: (tx) => ({
      category: categories.find((c) => c.id === tx.category_id) || null,
      cleanNote: tx.note || ''
    })
  });

  assert.deepEqual(inrView.availableCurrencies.map((c) => c.code).sort(), ['INR', 'USD']);
  assert.equal(inrView.activeCurrency, 'INR');
  assert.equal(inrView.totalExpense, 1500);
  assert.equal(inrView.totalLiquidBalance, 10000);
  assert.equal(inrView.walletCashflow.find((w) => w.id === 'w-inr')?.transferNet, 8500);

  const combinedHomeBalance = inrView.availableCurrencies.reduce(
    (sum, c) => sum + convertCurrencyAmount(c.balance, c.code, 'INR', DEFAULT_RATES_USD),
    0
  );
  assert.ok(combinedHomeBalance > 10000);

  const usdView = computeAnalytics({
    transactions: txs,
    categories,
    wallets,
    analyticsRange: 'month',
    currencyFilter: 'USD',
    homeCurrency: 'INR',
    resolveTxCategory: (tx) => ({
      category: categories.find((c) => c.id === tx.category_id) || null,
      cleanNote: tx.note || ''
    })
  });

  assert.equal(usdView.activeCurrency, 'USD');
  assert.equal(usdView.totalExpense, 50);
  assert.equal(usdView.totalIncome, 500);
  assert.equal(usdView.totalLiquidBalance, 200);
  assert.equal(usdView.walletCashflow.find((w) => w.id === 'w-usd')?.transferNet, -100);
});

test('supports strictly UN-recognized currencies, dynamic Intl metadata, search, and smart FX cache freshness', () => {
  const all = getAllCurrencies();
  assert.equal(all.length, UN_CURRENCY_CODES.size);
  assert.equal(all.length, 143);

  const clp = getCurrencyMeta('CLP');
  assert.equal(clp.decimals, 0);
  assert.ok(clp.name.toLowerCase().includes('chilean'));

  const kwd = getCurrencyMeta('KWD');
  assert.equal(kwd.decimals, 3);
  assert.equal(formatCurrencyAmount(12.345, 'KWD', { showCode: true }), 'KWD 12.345');

  const mvr = getCurrencyMeta('MVR');
  assert.equal(mvr.flag, '🇲🇻');

  // Ensure no currency exposes historical year ranges or non-UN territory/custom codes.
  for (const item of all) {
    assert.equal(/\d/.test(item.name), false, `Unexpected digit in currency name for ${item.code}: ${item.name}`);
  }
  for (const blocked of ['SLL', 'ZWL', 'MRO', 'STD', 'CNH', 'CLF', 'ANG', 'GGP', 'HKD', 'TWD', 'XCG', 'XPF', 'BTC', 'XYZ']) {
    assert.equal(all.some((c) => c.code === blocked), false);
    assert.equal(isSupportedCurrencyCode(blocked), false);
  }

  assert.equal(normalizeCurrencyCode('XYZ', 'INR'), 'INR');
  assert.equal(normalizeCurrencyCode('BTC', 'USD'), 'USD');

  const wonMatches = searchCurrencies('Won');
  assert.equal(wonMatches[0].code, 'KRW');
  assert.equal(wonMatches.some((c) => c.code === 'WON'), false);
  assert.equal(searchCurrencies('yen').some((c) => c.code === 'YEN'), false);
  assert.deepEqual(searchCurrencies('XYZ'), []);
  assert.deepEqual(searchCurrencies('BTC'), []);

  const filtered = filterUnRates({ KRW: 1395, KZT: 495.5, BTC: 0.00001, XCG: 1.79 });
  assert.equal(filtered.KRW, 1395);
  assert.equal(filtered.KZT, 495.5);
  assert.equal(filtered.BTC, undefined);
  assert.equal(filtered.XCG, undefined);

  const prevStorage = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v))
  };

  try {
    const fullRates = Object.fromEntries(Array.from(UN_CURRENCY_CODES).map((c) => [c, c === 'INR' ? 92.5 : 1.5]));
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const savedFresh = saveCachedFxRates(fullRates, new Date().toISOString(), { nextUpdateAt: futureIso });
    assert.equal(savedFresh.isFresh, true);
    assert.equal(loadCachedFxRates().isFresh, true);

    const pastIso = new Date(Date.now() - 60_000).toISOString();
    saveCachedFxRates(fullRates, new Date().toISOString(), { nextUpdateAt: pastIso });
    assert.equal(loadCachedFxRates().isFresh, false);

    // Partial cache (e.g., old 11-currency cache) forces refresh even with future timestamp.
    saveCachedFxRates({ USD: 1, INR: 92.5, EUR: 0.92 }, new Date().toISOString(), { nextUpdateAt: futureIso });
    assert.equal(loadCachedFxRates().isFresh, false);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('default quick currencies are INR, USD, EUR, AED, GHS and CurrencyPicker fits without horizontal scrolling', () => {
  assert.deepEqual(
    CURRENCIES.map((c) => c.code),
    ['INR', 'USD', 'EUR', 'AED', 'GHS']
  );

  const ghs = getCurrencyMeta('GHS');
  assert.equal(ghs.code, 'GHS');
  assert.equal(ghs.symbol, 'GH₵');
  assert.equal(ghs.decimals, 2);
  assert.equal(normalizeCurrencyCode('GH₵'), 'GHS');
  assert.equal(normalizeCurrencyCode('₵'), 'GHS');
  assert.ok(DEFAULT_RATES_USD.GHS > 0);
  assert.ok(convertCurrencyAmount(100, 'USD', 'GHS', DEFAULT_RATES_USD) > 100);

  const controlsSrc = readFileSync(new URL('../src/components/Controls.jsx', import.meta.url), 'utf8');
  assert.equal(controlsSrc.includes('thin-x-scroll'), false, 'CurrencyPicker should not use horizontal scroll container');
  assert.equal(controlsSrc.includes('Scroll currencies left'), false);
  assert.equal(controlsSrc.includes('Scroll currencies right'), false);
  assert.ok(controlsSrc.includes('flex-wrap items-center'));
  assert.ok(controlsSrc.includes('aria-label="Other currencies"'));
  assert.equal(controlsSrc.includes('<span>Other</span>'), false);
  assert.equal(controlsSrc.includes('<span>All</span>'), false);
});

test('multi-currency totals convert into selected homeCurrency without forcing INR conversion on single-currency or foreign users', () => {
  const nowIso = new Date().toISOString();
  const categories = [{ id: 'c-food', name: 'Food', type: 'expense', icon: 'utensils' }];
  const singleForeignWallet = [{ id: 'w-usd', name: 'Chase', balance: 500, currency: 'USD' }];
  const singleResult = computeAnalytics({
    transactions: [],
    categories,
    wallets: singleForeignWallet,
    analyticsRange: 'month',
    homeCurrency: 'EUR',
    resolveTxCategory: () => ({ category: null, cleanNote: '' })
  });
  assert.equal(singleResult.availableCurrencies.length, 1);
  assert.equal(singleResult.activeCurrency, 'USD');

  const multiWallets = [
    { id: 'w-usd', name: 'Chase', balance: 100, currency: 'USD' },
    { id: 'w-ghs', name: 'MoMo', balance: 155, currency: 'GHS' }
  ];
  const multiResult = computeAnalytics({
    transactions: [],
    categories,
    wallets: multiWallets,
    analyticsRange: 'month',
    homeCurrency: 'EUR',
    resolveTxCategory: () => ({ category: null, cleanNote: '' })
  });
  assert.equal(multiResult.availableCurrencies.length, 2);
  assert.equal(multiResult.homeCurrency, 'EUR');
  const combinedEur = multiResult.availableCurrencies.reduce(
    (sum, c) => sum + convertCurrencyAmount(c.balance, c.code, 'EUR', DEFAULT_RATES_USD),
    0
  );
  // 100 USD + 155 GHS (~10 USD) = ~110 USD -> ~101.09 EUR (never converted to INR)
  assert.ok(combinedEur > 95 && combinedEur < 110);

  const insightsTabSrc = readFileSync(new URL('../src/components/InsightsTab.jsx', import.meta.url), 'utf8');
  assert.ok(insightsTabSrc.includes('const hasMultipleCurrencies = currencyList.length > 1;'));

  const insightsControlsSrc = readFileSync(new URL('../src/components/insights/InsightsControls.jsx', import.meta.url), 'utf8');
  assert.ok(insightsControlsSrc.includes('availableCurrencies.length > 1 && hasMultipleCurrencies'));
  assert.equal(insightsControlsSrc.includes('availableCurrencies.length > 1 || hasMultipleCurrencies'), false);

  const currencySyncSrc = readFileSync(new URL('../src/hooks/useCurrencySync.js', import.meta.url), 'utf8');
  assert.ok(currencySyncSrc.includes('scheduleCloudCurrencyPush({ homeCurrency: normalized }, { immediateQueue: true })'));

  const themesTabSrc = readFileSync(new URL('../src/components/ThemesTab.jsx', import.meta.url), 'utf8');
  assert.equal(themesTabSrc.includes('₹12k'), false);
  assert.equal(themesTabSrc.includes('₹24,850'), false);
});
