import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocatePersonSettlement,
  computeAnalytics,
  computeClearedMyShare,
  computeSplitShareFromPreset,
  computeSplitSummary,
  formatNoteWithSplitTag,
  getCurrencyBucketAmount,
  getPersonalExpenseAmount,
  isSettlementTx,
  isSplitExpense,
  parseNoteTags,
  parseSplitWithTag
} from '../src/analytics.js';
import { walletChanges } from '../src/ledger.js';

const mockCategories = [
  { id: 'cat-food', name: 'Food & Drinks', type: 'expense', icon: '🍔', monthly_budget: 2000 },
  { id: 'cat-income', name: 'Income & Allowance', type: 'income', icon: '💰', monthly_budget: null }
];

const mockWallets = [
  { id: 'w-upi', name: 'UPI', balance: 5000 },
  { id: 'w-cash', name: 'Cash', balance: 1000 }
];

const resolveTxCategory = (tx) => ({
  category: mockCategories.find((c) => c.id === tx.category_id) || null,
  cleanNote: tx.note || ''
});

test('computes equal 1/2, 1/3, 1/n, owed, and custom split shares accurately', () => {
  assert.deepEqual(computeSplitShareFromPreset(1200, { enabled: true, mode: 'fraction', divisor: 2 }), {
    isSplit: true,
    myShare: 600,
    owed: 600,
    invalid: false
  });

  assert.deepEqual(computeSplitShareFromPreset(100, { enabled: true, mode: 'fraction', divisor: 3 }), {
    isSplit: true,
    myShare: 33.33,
    owed: 66.67,
    invalid: false
  });

  assert.deepEqual(computeSplitShareFromPreset(1000, { enabled: true, mode: 'fraction', divisor: 5, isCustomN: true }), {
    isSplit: true,
    myShare: 200,
    owed: 800,
    invalid: false
  });

  assert.deepEqual(computeSplitShareFromPreset(750, { enabled: true, mode: 'owed' }), {
    isSplit: true,
    myShare: 0,
    owed: 750,
    invalid: false
  });

  assert.deepEqual(computeSplitShareFromPreset(1200, { enabled: true, mode: 'custom', customShare: '400' }), {
    isSplit: true,
    myShare: 400,
    owed: 800,
    invalid: false
  });

  const invalidCustom = computeSplitShareFromPreset(1200, { enabled: true, mode: 'custom', customShare: '1200' });
  assert.equal(invalidCustom.invalid, true);
  assert.equal(invalidCustom.isSplit, false);
});

test('tracks partial and full settlements across wallets via splitSummary', () => {
  const splitTx = {
    id: 'tx-dinner',
    type: 'expense',
    wallet_id: 'w-upi',
    category_id: 'cat-food',
    amount: 1200,
    my_share: 400,
    created_at: new Date().toISOString()
  };
  const payback1 = {
    id: 'tx-settle-1',
    type: 'income',
    wallet_id: 'w-cash',
    amount: 500,
    split_parent_id: 'tx-dinner',
    created_at: new Date().toISOString()
  };
  const payback2 = {
    id: 'tx-settle-2',
    type: 'income',
    wallet_id: 'w-upi',
    amount: 300,
    split_parent_id: 'tx-dinner',
    created_at: new Date().toISOString()
  };

  assert.equal(isSplitExpense(splitTx), true);
  assert.equal(isSettlementTx(payback1), true);
  assert.equal(getPersonalExpenseAmount(splitTx), 400);

  const partialSummary = computeSplitSummary([splitTx, payback1]);
  assert.equal(partialSummary.totalPendingOwed, 300);
  assert.equal(partialSummary.pendingSplitCount, 1);
  assert.equal(partialSummary.splitInfoById.get('tx-dinner')?.isSettled, false);

  const fullSummary = computeSplitSummary([splitTx, payback1, payback2]);
  assert.equal(fullSummary.totalPendingOwed, 0);
  assert.equal(fullSummary.pendingSplitCount, 0);
  assert.equal(fullSummary.splitInfoById.get('tx-dinner')?.isSettled, true);
});

test('uses personal share in Insights and excludes settlements from income', () => {
  const nowIso = new Date().toISOString();
  const transactions = [
    {
      id: 'tx-salary',
      type: 'income',
      wallet_id: 'w-upi',
      category_id: 'cat-income',
      amount: 5000,
      created_at: nowIso
    },
    {
      id: 'tx-dinner',
      type: 'expense',
      wallet_id: 'w-upi',
      category_id: 'cat-food',
      amount: 1200,
      my_share: 400,
      note: 'Team Dinner',
      created_at: nowIso
    },
    {
      id: 'tx-reimburse-only',
      type: 'expense',
      wallet_id: 'w-upi',
      category_id: 'cat-food',
      amount: 600,
      my_share: 0,
      note: 'Office Cab',
      created_at: nowIso
    },
    {
      id: 'tx-payback',
      type: 'income',
      wallet_id: 'w-cash',
      amount: 800,
      split_parent_id: 'tx-dinner',
      note: 'Payback · Team Dinner',
      created_at: nowIso
    }
  ];

  // Wallet balance deltas still reflect actual cash leaving/entering wallets.
  assert.deepEqual(walletChanges(transactions[1]), [['w-upi', -1200]]);
  assert.deepEqual(walletChanges(transactions[3]), [['w-cash', 800]]);

  const analytics = computeAnalytics({
    transactions,
    categories: mockCategories,
    wallets: mockWallets,
    analyticsRange: 'month',
    resolveTxCategory
  });

  assert.equal(analytics.totalExpense, 400);
  assert.equal(analytics.totalIncome, 5000);
  assert.equal(analytics.totalSettledInPeriod, 800);
  assert.equal(analytics.owedCreatedInPeriod, 1400);
  assert.equal(analytics.expenseCount, 1);
  assert.equal(analytics.currentMonthCatTotals['cat-food'], 400);
  assert.equal(analytics.budgetedCategories[0]?.spent, 400);
  assert.equal(analytics.savingsRate, 92);
});

test('note tag helpers parse and format split person tags alongside shortcut category tags', () => {
  assert.deepEqual(parseSplitWithTag('Dinner [with:Alice]'), {
    cleanNote: 'Dinner',
    splitWith: 'Alice'
  });

  assert.deepEqual(parseNoteTags('Sushi [cat:Food & Drinks] [with:Bob Chen]'), {
    cleanNote: 'Sushi',
    tagCategoryName: 'Food & Drinks',
    splitWith: 'Bob Chen',
    receiveAmount: null
  });

  assert.equal(formatNoteWithSplitTag('Coffee [with:OldName]', 'Maya'), 'Coffee [with:Maya]');
  assert.equal(formatNoteWithSplitTag('Coffee [with:Maya]', ''), 'Coffee');
  assert.equal(formatNoteWithSplitTag('   ', 'Sam'), '[with:Sam]');
});

test('computeSplitSummary aggregates per-person balances and maps settlements to parent person', () => {
  const nowIso = new Date().toISOString();
  const transactions = [
    {
      id: 'tx-1',
      type: 'expense',
      wallet_id: 'w-upi',
      amount: 1000,
      my_share: 400,
      note: 'Dinner [with:Alice]',
      created_at: nowIso
    },
    {
      id: 'tx-2',
      type: 'expense',
      wallet_id: 'w-upi',
      amount: 500,
      my_share: 200,
      note: 'Cab [with:alice]',
      created_at: nowIso
    },
    {
      id: 'tx-3',
      type: 'expense',
      wallet_id: 'w-cash',
      amount: 400,
      my_share: 200,
      note: 'Movies [with:Bob]',
      created_at: nowIso
    },
    {
      id: 'tx-settle-1',
      type: 'income',
      wallet_id: 'w-upi',
      amount: 350,
      split_parent_id: 'tx-1',
      note: 'Payback · Alice · Dinner',
      created_at: nowIso
    }
  ];

  const summary = computeSplitSummary(transactions);
  assert.equal(summary.totalPendingOwed, 750);
  assert.equal(summary.splitInfoById.get('tx-1')?.splitWith, 'Alice');
  assert.equal(summary.splitInfoById.get('tx-1')?.pendingOwed, 250);
  assert.equal(summary.splitInfoById.get('tx-2')?.pendingOwed, 300);

  assert.equal(summary.personBalances.length, 2);
  const alice = summary.personBalances.find((p) => p.key === 'alice');
  const bob = summary.personBalances.find((p) => p.key === 'bob');
  assert.ok(alice && bob);
  assert.equal(alice.totalOwed, 900);
  assert.equal(alice.settledAmount, 350);
  assert.equal(alice.pendingOwed, 550);
  assert.equal(alice.pendingCount, 2);
  assert.deepEqual(alice.pendingTxIds.sort(), ['tx-1', 'tx-2']);
  assert.equal(bob.pendingOwed, 200);
  assert.ok(summary.knownSplitPeople.includes('Alice'));
  assert.ok(summary.knownSplitPeople.includes('Bob'));

  const settlement = transactions.find((tx) => tx.id === 'tx-settle-1');
  const linkedPerson = settlement?.split_parent_id
    ? summary.parentPersonByTxId.get(settlement.split_parent_id)
    : '';
  const linkedKey = typeof linkedPerson === 'string' ? linkedPerson.trim().toLowerCase() : linkedPerson?.key;
  assert.equal(linkedKey, 'alice');
});

test('computeSplitSummary keeps pending split totals isolated by source wallet currency', () => {
  const nowIso = new Date().toISOString();
  const multiWallets = [
    { id: 'w-inr', name: 'UPI', balance: 5000, currency: 'INR' },
    { id: 'w-usd', name: 'USD Card', balance: 400, currency: 'USD' }
  ];
  const txs = [
    {
      id: 'tx-inr',
      type: 'expense',
      wallet_id: 'w-inr',
      amount: 1000,
      my_share: 500,
      note: 'Lunch [with:Alex]',
      created_at: nowIso
    },
    {
      id: 'tx-usd',
      type: 'expense',
      wallet_id: 'w-usd',
      amount: 100,
      my_share: 40,
      note: 'Cab [with:Alex]',
      created_at: nowIso
    },
    {
      id: 'tx-usd-settle',
      type: 'income',
      wallet_id: 'w-usd',
      amount: 20,
      split_parent_id: 'tx-usd',
      note: 'Payback · Alex · Cab',
      created_at: nowIso
    }
  ];

  const summary = computeSplitSummary(txs, multiWallets, 'INR');
  assert.equal(summary.splitInfoById.get('tx-inr')?.currency, 'INR');
  assert.equal(summary.splitInfoById.get('tx-usd')?.currency, 'USD');
  assert.equal(summary.splitInfoById.get('tx-usd')?.pendingOwed, 40);

  const alex = summary.personBalances.find((p) => p.key === 'alex');
  assert.ok(alex);
  const alexInr = alex.pendingByCurrency.find((c) => c.currency === 'INR');
  const alexUsd = alex.pendingByCurrency.find((c) => c.currency === 'USD');
  assert.equal(alexInr?.pendingOwed, 500);
  assert.equal(alexUsd?.pendingOwed, 40);
  assert.equal(alexInr?.amount, 500);
  assert.equal(alexUsd?.amount, 40);
  assert.equal(getCurrencyBucketAmount(alexInr), 500);
  assert.equal(getCurrencyBucketAmount(alexUsd), 40);
  assert.deepEqual(alexInr?.pendingTxIds, ['tx-inr']);
  assert.deepEqual(alexUsd?.pendingTxIds, ['tx-usd']);
  assert.equal(summary.pendingByCurrency.find((c) => c.currency === 'INR')?.amount, 500);
  assert.equal(summary.pendingByCurrency.find((c) => c.currency === 'USD')?.amount, 40);
});

test('person.pendingByCurrency exposes non-zero amount alongside pendingOwed and getCurrencyBucketAmount resolves both', () => {
  const nowIso = new Date().toISOString();
  const splitShare = computeSplitShareFromPreset(110, { enabled: true, mode: 'fraction', divisor: 2 }, 'INR');
  assert.deepEqual(splitShare, { isSplit: true, myShare: 55, owed: 55, invalid: false });

  const tx = {
    id: 'tx-55-owed',
    type: 'expense',
    wallet_id: 'w-upi',
    category_id: 'cat-food',
    amount: 110,
    my_share: splitShare.myShare,
    note: 'Snacks [with:Rahul]',
    created_at: nowIso
  };
  const summary = computeSplitSummary([tx], mockWallets, 'INR');
  const rahul = summary.personBalances.find((p) => p.key === 'rahul');
  assert.ok(rahul);
  assert.equal(rahul.pendingOwed, 55);
  assert.equal(rahul.pendingByCurrency.length, 1);
  assert.equal(rahul.pendingByCurrency[0].pendingOwed, 55);
  assert.equal(rahul.pendingByCurrency[0].amount, 55);
  assert.equal(getCurrencyBucketAmount(rahul.pendingByCurrency[0]), 55);
  assert.equal(getCurrencyBucketAmount({ currency: 'INR', pendingOwed: 55 }), 55);
  assert.equal(getCurrencyBucketAmount({ currency: 'INR', amount: 55 }), 55);
  assert.equal(getCurrencyBucketAmount(null), 0);
});

test('computeClearedMyShare absorbs remaining due into my_share and updates summary & Insights accurately', () => {
  const nowIso = new Date().toISOString();

  // Example B: Total 127 divided by 2 (63.50 each), friend paid 60, user clears remaining 3.50 -> I paid 67
  const splitShare = computeSplitShareFromPreset(127, { enabled: true, mode: 'fraction', divisor: 2 }, 'INR');
  assert.deepEqual(splitShare, { isSplit: true, myShare: 63.5, owed: 63.5, invalid: false });

  const lunchTx = {
    id: 'tx-lunch-127',
    type: 'expense',
    wallet_id: 'w-upi',
    category_id: 'cat-food',
    amount: 127,
    my_share: splitShare.myShare,
    note: 'Lunch [with:Rahul]',
    created_at: nowIso
  };
  const payback60 = {
    id: 'tx-pay-60',
    type: 'income',
    wallet_id: 'w-upi',
    amount: 60,
    split_parent_id: 'tx-lunch-127',
    note: 'Payback · Rahul · Lunch',
    created_at: nowIso
  };

  const beforeClear = computeSplitSummary([lunchTx, payback60], mockWallets, 'INR');
  assert.equal(beforeClear.splitInfoById.get('tx-lunch-127')?.pendingOwed, 3.5);
  assert.equal(beforeClear.splitInfoById.get('tx-lunch-127')?.isSettled, false);

  const clearedLunch = computeClearedMyShare(lunchTx, 60, 'INR');
  assert.deepEqual(clearedLunch, {
    total: 127,
    settled: 60,
    prevMyShare: 63.5,
    nextMyShare: 67,
    absorbedAmount: 3.5
  });

  const updatedLunchTx = { ...lunchTx, my_share: clearedLunch.nextMyShare };
  const afterClear = computeSplitSummary([updatedLunchTx, payback60], mockWallets, 'INR');
  assert.equal(afterClear.totalPendingOwed, 0);
  assert.equal(afterClear.pendingSplitCount, 0);
  assert.equal(afterClear.splitInfoById.get('tx-lunch-127')?.pendingOwed, 0);
  assert.equal(afterClear.splitInfoById.get('tx-lunch-127')?.isSettled, true);
  assert.equal(afterClear.splitInfoById.get('tx-lunch-127')?.myShare, 67);
  assert.equal(afterClear.personBalances.find((p) => p.key === 'rahul')?.pendingOwed, 0);

  const analytics = computeAnalytics({
    transactions: [updatedLunchTx, payback60],
    categories: mockCategories,
    wallets: mockWallets,
    analyticsRange: 'month',
    resolveTxCategory
  });
  assert.equal(analytics.totalExpense, 67);
  assert.equal(analytics.grossOutflow, 127);
  assert.equal(analytics.totalSettledInPeriod, 60);
  assert.equal(analytics.owedCreatedInPeriod, 60);

  // Example A: Person due 123 (all owed or split), paid 120, remaining 3 absorbed by payer
  const allOwed123 = {
    id: 'tx-123',
    type: 'expense',
    wallet_id: 'w-upi',
    amount: 123,
    my_share: 0,
    created_at: nowIso
  };
  const cleared123 = computeClearedMyShare(allOwed123, 120, 'INR');
  assert.equal(cleared123.nextMyShare, 3);
  assert.equal(cleared123.absorbedAmount, 3);

  // Zero-settled full absorption (total 127, 0 paid back -> my_share becomes 127)
  const fullAbsorb = computeClearedMyShare(lunchTx, 0, 'INR');
  assert.equal(fullAbsorb.nextMyShare, 127);
  assert.equal(fullAbsorb.absorbedAmount, 63.5);
  assert.equal(isSplitExpense({ ...lunchTx, my_share: fullAbsorb.nextMyShare }), false);
  assert.equal(getPersonalExpenseAmount({ ...lunchTx, my_share: fullAbsorb.nextMyShare }), 127);
});

test('allocatePersonSettlement allocates partial paybacks FIFO and computes cleared shares cleanly across currencies', () => {
  const olderTx = {
    id: 'tx-old',
    type: 'expense',
    wallet_id: 'w-upi',
    amount: 200,
    my_share: 100,
    created_at: '2026-12-01T10:00:00Z'
  };
  const newerTx = {
    id: 'tx-new',
    type: 'expense',
    wallet_id: 'w-upi',
    amount: 46,
    my_share: 23,
    created_at: '2026-12-02T10:00:00Z'
  };

  // Total pending = 100 + 23 = 123; person pays 120 and user clears remaining 3
  const plan = allocatePersonSettlement(
    [
      { tx: newerTx, pendingOwed: 23, settledAmount: 0 },
      { tx: olderTx, pendingOwed: 100, settledAmount: 0 }
    ],
    120,
    'INR'
  );

  assert.equal(plan.totalRequested, 120);
  assert.equal(plan.totalApplied, 120);
  assert.equal(plan.totalRemaining, 3);
  assert.equal(plan.allocations[0].tx.id, 'tx-old');
  assert.equal(plan.allocations[0].paybackAmount, 100);
  assert.equal(plan.allocations[0].remainingOwed, 0);
  assert.equal(plan.allocations[0].absorbedIfCleared, 0);

  assert.equal(plan.allocations[1].tx.id, 'tx-new');
  assert.equal(plan.allocations[1].paybackAmount, 20);
  assert.equal(plan.allocations[1].remainingOwed, 3);
  assert.equal(plan.allocations[1].nextMyShareIfCleared, 26);
  assert.equal(plan.allocations[1].absorbedIfCleared, 3);

  // 3-decimal KWD and 0-decimal JPY precision
  const kwdPlan = allocatePersonSettlement(
    [
      {
        tx: { id: 'tx-kwd', type: 'expense', amount: 10.555, my_share: 5.278, created_at: '2026-12-01T10:00:00Z' },
        pendingOwed: 5.277,
        settledAmount: 0
      }
    ],
    5,
    'KWD'
  );
  assert.equal(kwdPlan.allocations[0].nextMyShareIfCleared, 5.555);
  assert.equal(kwdPlan.allocations[0].absorbedIfCleared, 0.277);

  const jpyPlan = allocatePersonSettlement(
    [
      {
        tx: { id: 'tx-jpy', type: 'expense', amount: 1001, my_share: 501, created_at: '2026-12-01T10:00:00Z' },
        pendingOwed: 500,
        settledAmount: 0
      }
    ],
    490,
    'JPY'
  );
  assert.equal(jpyPlan.allocations[0].nextMyShareIfCleared, 511);
  assert.equal(jpyPlan.allocations[0].absorbedIfCleared, 10);
});

test('computeSplitSummary ranks multi-currency personBalances and computes totalPendingOwed in homeCurrency using FX rates', () => {
  const nowIso = new Date().toISOString();
  const wallets = [
    { id: 'w-inr', name: 'INR', currency: 'INR', balance: 5000 },
    { id: 'w-usd', name: 'USD', currency: 'USD', balance: 500 }
  ];
  const rates = { USD: 1, INR: 80 };
  const txs = [
    {
      id: 'tx-inr-friend',
      type: 'expense',
      wallet_id: 'w-inr',
      amount: 1000,
      my_share: 500,
      note: 'Lunch [with:Ananya]',
      created_at: nowIso
    },
    {
      id: 'tx-usd-friend',
      type: 'expense',
      wallet_id: 'w-usd',
      amount: 100,
      my_share: 50,
      note: 'Hotel [with:Zara]',
      created_at: nowIso
    }
  ];

  const summary = computeSplitSummary(txs, wallets, 'INR', rates);
  // $50 USD * 80 = 4000 INR > ₹500 INR -> Zara ranks first, and headline total = 4500 INR
  assert.equal(summary.personBalances[0].name, 'Zara');
  assert.equal(summary.personBalances[0].pendingOwed, 4000);
  assert.equal(summary.personBalances[1].name, 'Ananya');
  assert.equal(summary.personBalances[1].pendingOwed, 500);
  assert.equal(summary.totalPendingOwed, 4500);
  assert.equal(summary.currency, 'INR');
  assert.equal(summary.pendingByCurrency.find((c) => c.currency === 'INR')?.amount, 500);
  assert.equal(summary.pendingByCurrency.find((c) => c.currency === 'USD')?.amount, 50);
});
