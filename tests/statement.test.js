import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStatementFilename,
  buildStatementHtml,
  buildStatementModel,
  resolveStatementPeriod,
  sanitizeCssColor
} from '../src/statement.js';

const NOW = new Date('2026-12-15T12:00:00Z');

test('resolveStatementPeriod handles ytd, last_month, all, and swapped custom dates cleanly', () => {
  const ytd = resolveStatementPeriod('ytd', '', '', NOW);
  assert.equal(ytd.label, 'Year to Date');
  assert.equal(ytd.startStr, '2026-01-01');
  assert.equal(ytd.endStr, '2026-12-15');

  const swapped = resolveStatementPeriod('custom', '2026-11-20', '2026-11-05', NOW);
  assert.equal(swapped.startStr, '2026-11-05');
  assert.equal(swapped.endStr, '2026-11-20');

  const lastMonth = resolveStatementPeriod('last_month', '', '', NOW);
  assert.equal(lastMonth.startStr, '2026-11-01');
  assert.equal(lastMonth.endStr, '2026-11-30');

  const all = resolveStatementPeriod('all', '', '', NOW);
  assert.equal(all.start, null);
  assert.equal(all.endStr, '2026-12-15');
});

test('buildStatementModel reconciles exact opening, running, and closing balances across past and future activity', () => {
  // Wallet currently sits at 11,400 after:
  // - Nov 28 income +10,000 (before Dec window)
  // - Dec 03 expense -1,000 (split, my_share 500 -> cash debit is still 1,000)
  // - Dec 05 income +3,000
  // - Dec 10 transfer out -500
  // - Dec 20 post-window expense -100 (after Dec 1-15 custom window)
  // Therefore at Dec 01 opening = 10,000; Dec 15 closing = 10,000 - 1,000 + 3,000 - 500 = 11,500
  const accounts = [
    { id: 'w-hdfc', name: 'HDFC Bank', type: 'Bank Account', balance: 11400, currency: 'INR', color: '#007A3D', icon: '🏦' },
    { id: 'w-cash', name: 'Cash Wallet', type: 'Cash', balance: 2500, currency: 'INR', color: '#FFB800', icon: '💵' }
  ];
  const categories = [{ id: 'c-food', name: 'Food', icon: '🍔' }];
  const tx = [
    { id: 't-0', type: 'income', wallet_id: 'w-hdfc', amount: 10000, created_at: '2026-11-28T09:00:00Z' },
    { id: 't-1', type: 'expense', wallet_id: 'w-hdfc', category_id: 'c-food', amount: 1000, my_share: 500, note: 'Dinner [with:Alex]', created_at: '2026-12-03T18:00:00Z' },
    { id: 't-2', type: 'income', wallet_id: 'w-hdfc', amount: 3000, note: 'Freelance', created_at: '2026-12-05T11:00:00Z' },
    { id: 't-3', type: 'transfer', wallet_id: 'w-hdfc', to_wallet_id: 'w-cash', amount: 500, note: 'ATM', created_at: '2026-12-10T10:00:00Z' },
    { id: 't-4', type: 'expense', wallet_id: 'w-hdfc', category_id: 'c-food', amount: 100, created_at: '2026-12-20T08:00:00Z' }
  ];

  const resolveTxCategory = (item) => ({
    category: categories.find((c) => c.id === item.category_id) || null,
    cleanNote: String(item.note || '').replace(/\s*\[with:[^\]]+\]/gi, '').trim(),
    splitWith: /\[with:([^\]]+)\]/i.exec(item.note || '')?.[1] || ''
  });

  const single = buildStatementModel({
    transactions: tx,
    accounts,
    selectedAccountIds: ['w-hdfc'],
    categories,
    rangeKey: 'custom',
    customStartDate: '2026-12-01',
    customEndDate: '2026-12-15',
    resolveTxCategory,
    homeCurrency: 'INR',
    now: NOW
  });

  assert.equal(single.selectedCount, 1);
  assert.equal(single.accountStatements[0].openingBalance, 10000);
  assert.equal(single.accountStatements[0].closingBalance, 11500);
  assert.equal(single.accountStatements[0].totalCredits, 3000);
  assert.equal(single.accountStatements[0].totalDebits, 1500);
  assert.deepEqual(
    single.accountStatements[0].rows.map((r) => r.runningBalance),
    [9000, 12000, 11500]
  );
  // Category summary tracks personal share (500) rather than gross cash debit (1,000)
  assert.equal(single.categoryBreakdown[0].name, 'Food');
  assert.equal(single.categoryBreakdown[0].total, 500);

  // Combined multi-account statement reconciles internal transfers neutrally
  const combined = buildStatementModel({
    transactions: tx,
    accounts,
    selectedAccountIds: ['w-hdfc', 'w-cash'],
    categories,
    rangeKey: 'custom',
    customStartDate: '2026-12-01',
    customEndDate: '2026-12-15',
    resolveTxCategory,
    homeCurrency: 'INR',
    layoutMode: 'combined',
    now: NOW
  });

  assert.equal(combined.selectedCount, 2);
  assert.equal(combined.currencyTotals[0].openingBalance, 12000);
  assert.equal(combined.currencyTotals[0].closingBalance, 14000);
  assert.deepEqual(
    combined.combinedRows.map((r) => r.runningBalance),
    [11000, 14000, 14000]
  );
  assert.equal(combined.combinedRows[2].isInternalTransfer, true);
});

test('buildStatementHtml escapes untrusted user input and includes print pagination rules', () => {
  const accounts = [
    { id: 'w-1', name: 'Wallet <script>alert(1)</script>', type: 'UPI / Wallet', balance: 500, currency: 'USD', color: '#004EEB', icon: '💳' }
  ];
  const tx = [
    { id: 't-1', type: 'expense', wallet_id: 'w-1', amount: 25.5, note: 'Coffee & "Bagel" <b>bold</b>', created_at: '2026-12-10T09:00:00Z' }
  ];

  const model = buildStatementModel({
    transactions: tx,
    accounts,
    selectedAccountIds: ['w-1'],
    rangeKey: 'month',
    homeCurrency: 'USD',
    resolveTxCategory: (row) => ({ category: { name: 'Food' }, cleanNote: row.note, splitWith: '' }),
    accountOwnerEmail: 'user+test@example.com',
    now: NOW
  });

  const html = buildStatementHtml(model);
  const filename = buildStatementFilename(model);

  assert.ok(filename.startsWith('Tolv-Statement-'));
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('@media print'));
  assert.ok(html.includes('window.print()'));
  assert.ok(html.includes('$25.50'));
});

test('sanitizeCssColor allows only valid hex or numeric rgb/rgba colors and blocks CSS injection', () => {
  assert.equal(sanitizeCssColor('#0f0'), '#0f0');
  assert.equal(sanitizeCssColor('#004EEB'), '#004EEB');
  assert.equal(sanitizeCssColor('#004EEB80'), '#004EEB80');
  assert.equal(sanitizeCssColor('rgb(12, 34, 56)'), 'rgb(12, 34, 56)');
  assert.equal(sanitizeCssColor('rgba(12, 34, 56, 0.5)'), 'rgba(12, 34, 56, 0.5)');

  assert.equal(sanitizeCssColor('#fff; background-image: url(https://evil.example)'), '#64748B');
  assert.equal(sanitizeCssColor('red; position: fixed'), '#64748B');
  assert.equal(sanitizeCssColor('rgb(300, 0, 0)'), '#64748B');
  assert.equal(sanitizeCssColor('url(javascript:alert(1))'), '#64748B');

  const model = buildStatementModel({
    transactions: [
      { id: 't-1', type: 'expense', wallet_id: 'w-bad', amount: 10, created_at: '2026-12-10T09:00:00Z' }
    ],
    accounts: [
      { id: 'w-bad', name: 'Bad Color', type: 'Cash', balance: 90, color: '#000;background:url(evil)' }
    ],
    selectedAccountIds: ['w-bad'],
    rangeKey: 'month',
    now: NOW
  });
  const html = buildStatementHtml(model);
  assert.equal(html.includes('url(evil)'), false);
  assert.ok(html.includes('border-left-color:#007A3D'));
  assert.ok(html.includes('background:#007A3D'));
});

test('buildStatementModel converts legacy mismatched tx.currency entries when fxRates are provided', () => {
  const model = buildStatementModel({
    accounts: [{ id: 'w-inr', name: 'Bank', type: 'Bank', balance: 1000, currency: 'INR', color: '#007A3D' }],
    selectedAccountIds: ['w-inr'],
    transactions: [
      { id: 'tx-usd', type: 'expense', wallet_id: 'w-inr', amount: 10, currency: 'USD', created_at: '2026-12-10T09:00:00Z' }
    ],
    rangeKey: 'month',
    homeCurrency: 'INR',
    fxRates: { USD: 1, INR: 85 },
    now: NOW
  });

  assert.equal(model.accountStatements[0].totalDebits, 850);
  assert.equal(model.accountStatements[0].openingBalance, 1850);
  assert.equal(model.accountStatements[0].closingBalance, 1000);
});