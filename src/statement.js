import {
  convertCurrencyAmount,
  formatCurrencyAmount,
  getCurrencyMeta,
  normalizeCurrencyCode,
  roundForCurrency
} from './currencies.js';
import {
  getPersonalExpenseAmount,
  getTransferReceiveAmount,
  isSettlementTx,
  isSplitExpense,
  resolvePeriodWindow
} from './analytics.js';
import { renderIconSvgHtml } from './iconRegistry.js';

const MS_PER_DAY = 86400000;

export const STATEMENT_RANGE_PRESETS = [
  { id: 'month', label: 'This Month' },
  { id: 'last_month', label: 'Last Month' },
  { id: 'week', label: 'Last 7D' },
  { id: '30d', label: 'Last 30D' },
  { id: '90d', label: 'Last 90D' },
  { id: 'ytd', label: 'Year to Date' },
  { id: 'all', label: 'All Time' },
  { id: 'custom', label: 'Custom' }
];

/**
 * Formats a Date in local calendar YYYY-MM-DD notation for date inputs and filenames.
 */
export function formatStatementDateInput(dateInput) {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(date.getTime())) return '';
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-');
}

function formatHumanDate(dateInput, includeYear = true) {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(includeYear ? { year: 'numeric' } : {})
  });
}

function formatStatementTimestamp(isoOrDate) {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (isNaN(date.getTime())) return { dateLabel: '—', timeLabel: '' };
  return {
    dateLabel: date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    timeLabel: date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
  };
}

/**
 * Resolves any statement preset (`month`, `last_month`, `week`, `30d`, `90d`, `ytd`, `all`, `custom`)
 * into concrete start/end Date bounds, YYYY-MM-DD input values, and human display labels.
 */
export function resolveStatementPeriod(rangeKey = 'month', customStartStr = '', customEndStr = '', now = new Date()) {
  const safeNow = now instanceof Date && !isNaN(now.getTime()) ? now : new Date();
  const todayEnd = new Date(safeNow.getFullYear(), safeNow.getMonth(), safeNow.getDate(), 23, 59, 59, 999);

  if (rangeKey === 'ytd') {
    const start = new Date(safeNow.getFullYear(), 0, 1, 0, 0, 0, 0);
    return {
      rangeKey: 'ytd',
      start,
      end: todayEnd,
      startStr: formatStatementDateInput(start),
      endStr: formatStatementDateInput(todayEnd),
      label: 'Year to Date',
      daysCount: Math.max(1, Math.round((todayEnd.getTime() - start.getTime()) / MS_PER_DAY)),
      periodText: `${formatHumanDate(start)} – ${formatHumanDate(todayEnd)}`
    };
  }

  const baseWindow = resolvePeriodWindow(rangeKey, customStartStr, customEndStr, safeNow);
  const startStr = baseWindow.start ? formatStatementDateInput(baseWindow.start) : '';
  const endStr = formatStatementDateInput(baseWindow.end);
  const periodText = baseWindow.start
    ? `${formatHumanDate(baseWindow.start)} – ${formatHumanDate(baseWindow.end)}`
    : `Up to ${formatHumanDate(baseWindow.end)}`;

  return {
    rangeKey,
    start: baseWindow.start,
    end: baseWindow.end,
    startStr,
    endStr,
    label: baseWindow.label,
    daysCount: baseWindow.daysCount,
    periodText
  };
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_COLOR_RE = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+|1\.0+))?\s*\)$/i;

/**
 * Validates CSS color strings strictly against hex (#RGB/#RRGGBB/#RRGGBBAA)
 * or numeric rgb()/rgba() values so untrusted account colors cannot inject styles.
 */
export function sanitizeCssColor(value, fallback = '#64748B') {
  const text = String(value ?? '').trim();
  if (HEX_COLOR_RE.test(text)) return text;
  const match = text.match(RGB_COLOR_RE);
  if (match) {
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    if (r <= 255 && g <= 255 && b <= 255) {
      if (match[4] !== undefined) {
        const a = Number(match[4]);
        if (Number.isFinite(a) && a >= 0 && a <= 1) {
          return `rgba(${r}, ${g}, ${b}, ${a})`;
        }
      } else {
        return `rgb(${r}, ${g}, ${b})`;
      }
    }
  }
  return fallback;
}

/**
 * Escapes arbitrary user-entered text before interpolation into standalone HTML markup.
 */
export function escapeStatementHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBankAmount(amount, currencyCode, { signed = false, showPlus = false } = {}) {
  const code = normalizeCurrencyCode(currencyCode, 'INR');
  const meta = getCurrencyMeta(code);
  const formatted = formatCurrencyAmount(amount, code, {
    minimumFractionDigits: meta.decimals,
    maximumFractionDigits: meta.decimals,
    signed
  });
  if (showPlus && amount > 0 && !formatted.startsWith('+')) {
    return `+${formatted}`;
  }
  return formatted;
}

function getTxEntryTimestamp(tx) {
  if (!tx?.created_at) return null;
  const ts = Date.parse(tx.created_at);
  return Number.isFinite(ts) ? ts : null;
}

function isTxInRange(tx, startMs, endMs) {
  const ts = getTxEntryTimestamp(tx);
  if (ts === null) return startMs === null;
  if (startMs !== null && ts < startMs) return false;
  if (endMs !== null && ts > endMs) return false;
  return true;
}

function compareTxChronological(a, b) {
  const tsA = getTxEntryTimestamp(a) ?? 0;
  const tsB = getTxEntryTimestamp(b) ?? 0;
  if (tsA !== tsB) return tsA - tsB;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

function buildRowMeta(tx, { accountById, resolveTxCategory, homeCurrency }) {
  const sourceAcct = accountById.get(tx.wallet_id);
  const destAcct = accountById.get(tx.to_wallet_id);
  const resolved = typeof resolveTxCategory === 'function' ? resolveTxCategory(tx) : {};
  const category = resolved?.category || null;
  const cleanNote = resolved?.cleanNote || '';
  const splitWith = resolved?.splitWith || '';
  const isSettlement = isSettlementTx(tx);
  const splitParent = isSplitExpense(tx);
  const srcCurr = normalizeCurrencyCode(tx.currency || sourceAcct?.currency || homeCurrency, homeCurrency);
  const personalShare = splitParent ? getPersonalExpenseAmount(tx, getCurrencyMeta(srcCurr).decimals) : null;
  const { dateLabel, timeLabel } = formatStatementTimestamp(tx.created_at);

  return {
    sourceAcct,
    destAcct,
    category,
    cleanNote,
    splitWith,
    isSettlement,
    splitParent,
    srcCurr,
    personalShare,
    dateLabel,
    timeLabel
  };
}

/**
 * Computes exact per-account, combined, per-currency, and category reconciled statement data.
 * Opening & closing balances are worked backward from live wallet balances so every row reconciles.
 */
export function buildStatementModel({
  transactions = [],
  accounts = [],
  selectedAccountIds = [],
  categories: _categories = [],
  rangeKey = 'month',
  customStartDate = '',
  customEndDate = '',
  homeCurrency = 'INR',
  fxRates = null,
  resolveTxCategory = null,
  accountOwnerEmail = '',
  layoutMode = 'by_account',
  includeCategories = true,
  now = new Date()
}) {
  const baseHome = normalizeCurrencyCode(homeCurrency, 'INR');
  const safeAccounts = Array.isArray(accounts) ? accounts : [];
  const safeTransactions = Array.isArray(transactions) ? transactions : [];
  const accountById = new Map(safeAccounts.map((a) => [a.id, a]));

  const selectedSet = new Set(
    Array.isArray(selectedAccountIds) && selectedAccountIds.length > 0
      ? selectedAccountIds
      : safeAccounts.map((a) => a.id)
  );
  const selectedAccounts = safeAccounts.filter((a) => selectedSet.has(a.id));

  const period = resolveStatementPeriod(rangeKey, customStartDate, customEndDate, now);
  const startMs = period.start ? period.start.getTime() : null;
  const endMs = period.end ? period.end.getTime() : null;

  // Sort ascending chronologically once so both per-account and combined ledgers share exact ordering.
  const chronologicalTx = [...safeTransactions].sort(compareTxChronological);

  let earliestInPeriodTs = null;
  let latestInPeriodTs = null;

  const accountStatements = selectedAccounts.map((acct) => {
    const currency = normalizeCurrencyCode(acct?.currency || baseHome, baseHome);
    const decimals = getCurrencyMeta(currency).decimals;
    const currentBalance = roundForCurrency(Number(acct?.balance) || 0, currency);

    let postPeriodDelta = 0;
    let periodDelta = 0;
    let totalCredits = 0;
    let totalDebits = 0;
    let transferIn = 0;
    let transferOut = 0;
    const rawEntries = [];

    for (const tx of chronologicalTx) {
      const touchesSource = tx?.wallet_id === acct.id;
      const touchesDest = tx?.type === 'transfer' && tx?.to_wallet_id === acct.id;
      if (!touchesSource && !touchesDest) continue;

      const rawAmt = Math.max(0, Number(tx.amount) || 0);
      const txExplicitCurr = tx?.currency ? normalizeCurrencyCode(tx.currency, currency) : null;
      const amt =
        txExplicitCurr && txExplicitCurr !== currency && fxRates
          ? convertCurrencyAmount(rawAmt, txExplicitCurr, currency, fxRates)
          : rawAmt;
      const txRecv = touchesDest ? getTransferReceiveAmount(tx) : 0;

      let delta = 0;
      if (tx.type === 'transfer') {
        if (touchesSource) delta -= amt;
        if (touchesDest) delta += txRecv;
      } else if (tx.type === 'income') {
        delta += amt;
      } else {
        delta -= amt;
      }
      delta = roundForCurrency(delta, currency);

      const ts = getTxEntryTimestamp(tx);
      if (ts !== null && endMs !== null && ts > endMs) {
        postPeriodDelta = roundForCurrency(postPeriodDelta + delta, currency);
        continue;
      }

      if (!isTxInRange(tx, startMs, endMs)) continue;

      if (ts !== null) {
        if (earliestInPeriodTs === null || ts < earliestInPeriodTs) earliestInPeriodTs = ts;
        if (latestInPeriodTs === null || ts > latestInPeriodTs) latestInPeriodTs = ts;
      }

      const credit = delta > 0 ? roundForCurrency(delta, currency) : 0;
      const debit = delta < 0 ? roundForCurrency(Math.abs(delta), currency) : 0;
      periodDelta = roundForCurrency(periodDelta + delta, currency);
      totalCredits = roundForCurrency(totalCredits + credit, currency);
      totalDebits = roundForCurrency(totalDebits + debit, currency);

      if (tx.type === 'transfer') {
        if (touchesSource && !touchesDest) transferOut = roundForCurrency(transferOut + amt, currency);
        if (touchesDest && !touchesSource) transferIn = roundForCurrency(transferIn + txRecv, currency);
      }

      const meta = buildRowMeta(tx, { accountById, resolveTxCategory, homeCurrency: baseHome });
      let title = meta.category?.name || (tx.type === 'income' ? 'Income' : 'Expense');
      let typeLabel = tx.type === 'income' ? 'Credit' : 'Debit';
      if (meta.isSettlement) {
        title = 'Split Payback';
        typeLabel = 'Payback';
      } else if (tx.type === 'transfer') {
        if (touchesSource && touchesDest) {
          title = `Self Transfer (${acct.name})`;
          typeLabel = 'Transfer';
        } else if (touchesSource) {
          title = `To ${meta.destAcct?.name || 'Account'}`;
          typeLabel = 'Transfer Out';
        } else {
          title = `From ${meta.sourceAcct?.name || 'Account'}`;
          typeLabel = 'Transfer In';
        }
      }

      const detailParts = [];
      if (meta.cleanNote) detailParts.push(meta.cleanNote);
      if (meta.splitParent && meta.splitWith) {
        detailParts.push(`Split w/ ${meta.splitWith} (Your share ${formatBankAmount(meta.personalShare, currency)})`);
      } else if (meta.splitParent) {
        detailParts.push(`Split (Your share ${formatBankAmount(meta.personalShare, currency)})`);
      }

      rawEntries.push({
        id: tx.id,
        tx,
        dateLabel: meta.dateLabel,
        timeLabel: meta.timeLabel,
        title,
        icon: tx.type === 'transfer' ? 'arrow-left-right' : meta.isSettlement ? 'handshake' : meta.category?.icon || '',
        typeLabel,
        details: detailParts.join(' · '),
        credit,
        debit,
        delta,
        decimals,
        currency,
        runningBalance: 0
      });
    }

    const closingBalance = roundForCurrency(currentBalance - postPeriodDelta, currency);
    const openingBalance = roundForCurrency(closingBalance - periodDelta, currency);

    let running = openingBalance;
    const rows = rawEntries.map((row) => {
      running = roundForCurrency(running + row.delta, currency);
      return { ...row, runningBalance: running };
    });

    return {
      account: acct,
      id: acct.id,
      name: acct.name || 'Account',
      type: acct.type || 'Account',
      icon: acct.icon || 'credit-card',
      color: sanitizeCssColor(acct.color, '#007A3D'),
      currency,
      decimals,
      openingBalance,
      closingBalance,
      periodDelta,
      totalCredits,
      totalDebits,
      transferIn,
      transferOut,
      entryCount: rows.length,
      rows
    };
  });

  // Group per-currency consolidated totals across selected accounts.
  const currencyMap = new Map();
  for (const stmt of accountStatements) {
    if (!currencyMap.has(stmt.currency)) {
      currencyMap.set(stmt.currency, {
        currency: stmt.currency,
        symbol: getCurrencyMeta(stmt.currency).symbol,
        accountCount: 0,
        openingBalance: 0,
        closingBalance: 0,
        netChange: 0,
        grossCredits: 0,
        grossDebits: 0
      });
    }
    const bucket = currencyMap.get(stmt.currency);
    bucket.accountCount += 1;
    bucket.openingBalance = roundForCurrency(bucket.openingBalance + stmt.openingBalance, stmt.currency);
    bucket.closingBalance = roundForCurrency(bucket.closingBalance + stmt.closingBalance, stmt.currency);
    bucket.netChange = roundForCurrency(bucket.netChange + stmt.periodDelta, stmt.currency);
    bucket.grossCredits = roundForCurrency(bucket.grossCredits + stmt.totalCredits, stmt.currency);
    bucket.grossDebits = roundForCurrency(bucket.grossDebits + stmt.totalDebits, stmt.currency);
  }
  const currencyTotals = Array.from(currencyMap.values());
  const isSingleCurrency = currencyTotals.length === 1;

  // Build Combined chronological ledger across selected accounts (avoiding duplicate counts on internal transfers).
  const combinedRows = [];
  const combinedRunningByCurrency = new Map(
    currencyTotals.map((c) => [c.currency, c.openingBalance])
  );
  const categoryBreakdownMap = new Map();

  for (const tx of chronologicalTx) {
    const srcInSelected = Boolean(tx?.wallet_id && selectedSet.has(tx.wallet_id));
    const dstInSelected = Boolean(tx?.type === 'transfer' && tx?.to_wallet_id && selectedSet.has(tx.to_wallet_id));
    if (!srcInSelected && !dstInSelected) continue;
    if (!isTxInRange(tx, startMs, endMs)) continue;

    const meta = buildRowMeta(tx, { accountById, resolveTxCategory, homeCurrency: baseHome });
    const srcCurr = meta.srcCurr;
    const dstCurr = meta.destAcct
      ? normalizeCurrencyCode(meta.destAcct.currency || srcCurr, srcCurr)
      : srcCurr;
    const amt = Math.max(0, Number(tx.amount) || 0);
    const recvAmt = tx.type === 'transfer' ? getTransferReceiveAmount(tx) : 0;

    // Track category personal spending across selected accounts.
    if (includeCategories && tx.type === 'expense' && srcInSelected) {
      const personalSpend = getPersonalExpenseAmount(tx, getCurrencyMeta(srcCurr).decimals);
      if (personalSpend > 0) {
        const catId = meta.category?.id || tx.category_id || 'uncategorized';
        const catKey = `${srcCurr}|${catId}`;
        if (!categoryBreakdownMap.has(catKey)) {
          categoryBreakdownMap.set(catKey, {
            key: catKey,
            name: meta.category?.name || 'Uncategorized',
            icon: meta.category?.icon || 'package',
            currency: srcCurr,
            total: 0,
            count: 0
          });
        }
        const entry = categoryBreakdownMap.get(catKey);
        entry.total = roundForCurrency(entry.total + personalSpend, srcCurr);
        entry.count += 1;
      }
    }

    let accountLabel = meta.sourceAcct?.name || 'Account';
    let title = meta.category?.name || (tx.type === 'income' ? 'Income' : 'Expense');
    let typeLabel = tx.type === 'income' ? 'Credit' : 'Debit';
    let credit = 0;
    let debit = 0;
    let rowCurrency = srcCurr;
    let isInternalTransfer = false;

    if (tx.type === 'transfer') {
      const srcName = meta.sourceAcct?.name || 'Account';
      const dstName = meta.destAcct?.name || 'Account';
      if (srcInSelected && dstInSelected) {
        isInternalTransfer = true;
        accountLabel = `${srcName} → ${dstName}`;
        title = 'Internal Transfer';
        typeLabel = 'Internal';
        if (srcCurr === dstCurr) {
          // Same-currency internal move leaves consolidated currency balance unchanged.
          credit = 0;
          debit = 0;
        } else {
          // Cross-currency internal transfer affects two currency buckets cleanly.
          const prevSrc = combinedRunningByCurrency.get(srcCurr) || 0;
          combinedRunningByCurrency.set(srcCurr, roundForCurrency(prevSrc - amt, srcCurr));
          const prevDst = combinedRunningByCurrency.get(dstCurr) || 0;
          combinedRunningByCurrency.set(dstCurr, roundForCurrency(prevDst + recvAmt, dstCurr));
        }
      } else if (srcInSelected) {
        accountLabel = srcName;
        title = `To ${dstName}`;
        typeLabel = 'Transfer Out';
        debit = roundForCurrency(amt, srcCurr);
      } else {
        accountLabel = dstName;
        title = `From ${srcName}`;
        typeLabel = 'Transfer In';
        credit = roundForCurrency(recvAmt, dstCurr);
        rowCurrency = dstCurr;
      }
    } else if (tx.type === 'income') {
      credit = roundForCurrency(amt, srcCurr);
      if (meta.isSettlement) {
        title = 'Split Payback';
        typeLabel = 'Payback';
      }
    } else {
      debit = roundForCurrency(amt, srcCurr);
    }

    const delta = roundForCurrency(credit - debit, rowCurrency);
    if (!isInternalTransfer || srcCurr === dstCurr) {
      const prevRun = combinedRunningByCurrency.get(rowCurrency) || 0;
      combinedRunningByCurrency.set(rowCurrency, roundForCurrency(prevRun + delta, rowCurrency));
    }
    const runningBalance = isSingleCurrency
      ? combinedRunningByCurrency.get(rowCurrency)
      : null;

    const detailParts = [];
    if (meta.cleanNote) detailParts.push(meta.cleanNote);
    if (isInternalTransfer) {
      detailParts.push(
        srcCurr === dstCurr
          ? `Moved ${formatBankAmount(amt, srcCurr)}`
          : `Sent ${formatBankAmount(amt, srcCurr)} → Received ${formatBankAmount(recvAmt, dstCurr)}`
      );
    } else if (meta.splitParent && meta.splitWith) {
      detailParts.push(`Split w/ ${meta.splitWith} (Your share ${formatBankAmount(meta.personalShare, srcCurr)})`);
    } else if (meta.splitParent) {
      detailParts.push(`Split (Your share ${formatBankAmount(meta.personalShare, srcCurr)})`);
    }

    combinedRows.push({
      id: tx.id,
      dateLabel: meta.dateLabel,
      timeLabel: meta.timeLabel,
      accountLabel,
      accountColor: sanitizeCssColor(
        dstInSelected && !srcInSelected ? meta.destAcct?.color : meta.sourceAcct?.color,
        '#007A3D'
      ),
      title,
      icon: tx.type === 'transfer' ? 'arrow-left-right' : meta.isSettlement ? 'handshake' : meta.category?.icon || '',
      typeLabel,
      details: detailParts.join(' · '),
      credit,
      debit,
      delta,
      currency: rowCurrency,
      isInternalTransfer,
      internalAmountText: isInternalTransfer ? formatBankAmount(amt, srcCurr) : '',
      runningBalance
    });
  }

  // Group category spend totals by currency for share calculation.
  const spendTotalByCurrency = new Map();
  for (const row of categoryBreakdownMap.values()) {
    spendTotalByCurrency.set(
      row.currency,
      roundForCurrency((spendTotalByCurrency.get(row.currency) || 0) + row.total, row.currency)
    );
  }
  const categoryBreakdown = Array.from(categoryBreakdownMap.values())
    .sort((a, b) => b.total - a.total)
    .map((item) => {
      const totalInCurr = spendTotalByCurrency.get(item.currency) || 0;
      return {
        ...item,
        sharePct: totalInCurr > 0 ? Math.round((item.total / totalInCurr) * 1000) / 10 : 0
      };
    });

  const resolvedPeriodText =
    rangeKey === 'all' && earliestInPeriodTs !== null
      ? `${formatHumanDate(new Date(earliestInPeriodTs))} – ${formatHumanDate(period.end)}`
      : period.periodText;

  return {
    title: selectedAccounts.length === 1 ? `${selectedAccounts[0].name} Statement` : 'Consolidated Account Statement',
    generatedAt: formatHumanDate(now, true),
    generatedTime: formatStatementTimestamp(now).timeLabel,
    periodLabel: period.label,
    periodText: resolvedPeriodText,
    rangeKey,
    ownerEmail: accountOwnerEmail || '',
    layoutMode: selectedAccounts.length <= 1 ? 'by_account' : layoutMode,
    includeCategories: Boolean(includeCategories) && categoryBreakdown.length > 0,
    isSingleCurrency,
    primaryCurrency: currencyTotals[0]?.currency || baseHome,
    selectedCount: selectedAccounts.length,
    totalCount: safeAccounts.length,
    totalMatchedCount: combinedRows.length,
    accountStatements,
    currencyTotals,
    combinedRows,
    categoryBreakdown
  };
}

/**
 * Generates a clean, filename-safe descriptor for Print/PDF titles and HTML statement downloads.
 */
export function buildStatementFilename(model) {
  const acctPart =
    model?.selectedCount === 1
      ? String(model.accountStatements?.[0]?.name || 'Account')
          .replace(/[^A-Za-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 28) || 'Account'
      : model?.selectedCount === model?.totalCount
      ? 'All-Accounts'
      : `${model?.selectedCount || 1}-Accounts`;
  const periodPart = String(model?.periodLabel || 'Statement')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const dateTag = formatStatementDateInput(new Date());
  return `Tolv-Statement-${acctPart}-${periodPart}-${dateTag}`;
}

export const STATEMENT_PRINT_CSS = `
  .vs-doc {
    font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
    color: #0F172A;
    background: #FFFFFF;
    max-width: 820px;
    margin: 0 auto;
    padding: 24px 28px 36px;
    line-height: 1.45;
    font-size: 12px;
    -webkit-font-smoothing: antialiased;
  }
  .vs-doc * { box-sizing: border-box; }
  .vs-mono { font-variant-numeric: tabular-nums; }
  .vs-display { font-family: 'Space Grotesk', 'Plus Jakarta Sans', -apple-system, sans-serif; }
  .vs-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 20px;
    padding-bottom: 16px;
    border-bottom: 2px solid #0F172A;
    margin-bottom: 18px;
  }
  .vs-brand { display: flex; align-items: center; gap: 12px; }
  .vs-brand-title { font-size: 20px; font-weight: 800; letter-spacing: -0.02em; color: #0F172A; margin: 0; line-height: 1.1; }
  .vs-brand-sub { font-size: 11px; font-weight: 600; color: #475569; margin: 2px 0 0; }
  .vs-meta-box {
    text-align: right;
    font-size: 11px;
    color: #334155;
    background: #F8FAFC;
    border: 1px solid #E2E8F0;
    border-radius: 10px;
    padding: 8px 12px;
    min-width: 215px;
  }
  .vs-meta-row { display: flex; justify-content: space-between; gap: 12px; padding: 1.5px 0; }
  .vs-meta-label { color: #64748B; font-weight: 600; }
  .vs-meta-val { color: #0F172A; font-weight: 700; }
  .vs-section-title {
    font-size: 10px;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: #475569;
    margin: 16px 0 8px;
  }
  .vs-kpi-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 8px;
    margin-bottom: 10px;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .vs-kpi-card {
    border: 1px solid #CBD5E1;
    border-radius: 10px;
    padding: 9px 10px;
    background: #F8FAFC;
  }
  .vs-kpi-card--closing {
    border-color: #0F172A;
    background: #F1F5F9;
  }
  .vs-kpi-label {
    font-size: 9.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #64748B;
    margin-bottom: 3px;
  }
  .vs-kpi-val { font-size: 14px; font-weight: 800; color: #0F172A; }
  .vs-pos { color: #047857; }
  .vs-neg { color: #BE123C; }
  .vs-muted { color: #64748B; }
  .vs-table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 14px;
    font-size: 11px;
  }
  .vs-table thead { display: table-header-group; }
  .vs-table th {
    background: #F1F5F9;
    color: #334155;
    font-weight: 700;
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    padding: 7px 8px;
    border-top: 1px solid #CBD5E1;
    border-bottom: 1px solid #CBD5E1;
    text-align: left;
  }
  .vs-table td {
    padding: 6.5px 8px;
    border-bottom: 1px solid #E2E8F0;
    vertical-align: top;
    color: #0F172A;
  }
  .vs-table tr { break-inside: avoid; page-break-inside: avoid; }
  .vs-table tr.vs-band-row td {
    background: #F8FAFC;
    font-weight: 700;
    color: #1E293B;
  }
  .vs-right { text-align: right !important; white-space: nowrap; }
  .vs-acct-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    background: #F8FAFC;
    border: 1px solid #CBD5E1;
    border-left: 4px solid #0F172A;
    border-radius: 10px;
    padding: 8px 12px;
    margin: 14px 0 8px;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .vs-dot {
    display: inline-block;
    width: 9px;
    height: 9px;
    border-radius: 999px;
    margin-right: 6px;
    vertical-align: middle;
  }
  .vs-inline-icon {
    display: inline-block;
    width: 13px;
    height: 13px;
    vertical-align: -2px;
    margin-right: 4px;
    flex-shrink: 0;
  }
  .vs-inline-emoji {
    display: inline-block;
    margin-right: 4px;
    line-height: 1;
  }
  .vs-badge {
    display: inline-block;
    padding: 1.5px 6px;
    border-radius: 999px;
    font-size: 9.5px;
    font-weight: 700;
    background: #E2E8F0;
    color: #334155;
  }
  .vs-cat-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
    margin-bottom: 14px;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .vs-cat-chip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border: 1px solid #E2E8F0;
    border-radius: 8px;
    font-size: 10.5px;
    background: #FFFFFF;
  }
  .vs-footer {
    margin-top: 20px;
    padding-top: 10px;
    border-top: 1px dashed #CBD5E1;
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 10px;
    color: #64748B;
  }
  .vs-toolbar {
    max-width: 820px;
    margin: 14px auto 0;
    padding: 0 28px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }
  .vs-print-btn {
    background: #0F172A;
    color: #FFFFFF;
    border: 0;
    border-radius: 999px;
    padding: 9px 18px;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    font-family: inherit;
  }
  @media print {
    @page {
      size: A4 portrait;
      margin: 12mm 11mm 14mm 11mm;
    }
    .no-print { display: none !important; }
    .vs-doc {
      max-width: none;
      padding: 0;
      margin: 0;
    }
  }
  @media (max-width: 640px) {
    .vs-doc { padding: 14px; }
    .vs-header { flex-direction: column; }
    .vs-meta-box { width: 100%; text-align: left; }
    .vs-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .vs-cat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
`;

const BRAND_LOGO_MARK_SVG = `
  <svg width="36" height="36" viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <rect x="13" y="25" width="40" height="28" rx="6.5" fill="#0B0F19" />
    <rect x="20" y="15" width="7" height="14" rx="2.5" fill="#38BDF8" stroke="#0B0F19" stroke-width="2.2" />
    <rect x="29" y="10" width="7" height="19" rx="2.5" fill="#34D399" stroke="#0B0F19" stroke-width="2.2" />
    <rect x="38" y="5" width="7" height="24" rx="2.5" fill="#C4F042" stroke="#0B0F19" stroke-width="2.2" />
    <rect x="12" y="24" width="40" height="27" rx="6.5" fill="#DCE5F2" stroke="#0B0F19" stroke-width="2.4" />
    <rect x="40" y="33.5" width="13.5" height="8.5" rx="4.25" fill="#1B2336" stroke="#0B0F19" stroke-width="2" />
    <circle cx="44.5" cy="37.75" r="2" fill="#C4F042" />
  </svg>
`;

/**
 * Renders the printable inner markup shared identically between in-app Print/Save-PDF
 * and standalone downloaded `.html` statements.
 */
export function buildStatementBodyMarkup(model) {
  const acctNamesPreview =
    model.selectedCount <= 3
      ? model.accountStatements.map((a) => escapeStatementHtml(a.name)).join(', ')
      : `${model.accountStatements
          .slice(0, 2)
          .map((a) => escapeStatementHtml(a.name))
          .join(', ')} + ${model.selectedCount - 2} more`;

  const currencyCardsHtml = model.currencyTotals
    .map(
      (c) => `
      <div>
        ${
          model.currencyTotals.length > 1
            ? `<div class="vs-section-title vs-display">Currency Summary · ${escapeStatementHtml(c.currency)}</div>`
            : ''
        }
        <div class="vs-kpi-grid">
          <div class="vs-kpi-card">
            <div class="vs-kpi-label">Opening Balance</div>
            <div class="vs-kpi-val vs-display vs-mono">${escapeStatementHtml(formatBankAmount(c.openingBalance, c.currency))}</div>
          </div>
          <div class="vs-kpi-card">
            <div class="vs-kpi-label">Total Credits</div>
            <div class="vs-kpi-val vs-display vs-mono vs-pos">${escapeStatementHtml(formatBankAmount(c.grossCredits, c.currency, { showPlus: true }))}</div>
          </div>
          <div class="vs-kpi-card">
            <div class="vs-kpi-label">Total Debits</div>
            <div class="vs-kpi-val vs-display vs-mono vs-neg">${escapeStatementHtml(
              c.grossDebits > 0 ? `-${formatBankAmount(c.grossDebits, c.currency)}` : formatBankAmount(0, c.currency)
            )}</div>
          </div>
          <div class="vs-kpi-card">
            <div class="vs-kpi-label">Net Change</div>
            <div class="vs-kpi-val vs-display vs-mono ${c.netChange >= 0 ? 'vs-pos' : 'vs-neg'}">${escapeStatementHtml(
              formatBankAmount(c.netChange, c.currency, { signed: true, showPlus: true })
            )}</div>
          </div>
          <div class="vs-kpi-card vs-kpi-card--closing">
            <div class="vs-kpi-label">Closing Balance</div>
            <div class="vs-kpi-val vs-display vs-mono">${escapeStatementHtml(formatBankAmount(c.closingBalance, c.currency))}</div>
          </div>
        </div>
      </div>
    `
    )
    .join('');

  const accountSummaryTableHtml = `
    <div class="vs-section-title vs-display">Accounts Included (${model.selectedCount})</div>
    <table class="vs-table">
      <thead>
        <tr>
          <th>Account</th>
          <th>Currency</th>
          <th class="vs-right">Opening</th>
          <th class="vs-right">Credits</th>
          <th class="vs-right">Debits</th>
          <th class="vs-right">Closing</th>
          <th class="vs-right">Entries</th>
        </tr>
      </thead>
      <tbody>
        ${model.accountStatements
          .map(
            (s) => `
          <tr>
            <td>
              <span class="vs-dot" style="background:${sanitizeCssColor(s.color)}"></span>
              <strong>${escapeStatementHtml(s.name)}</strong>
              <span class="vs-muted"> · ${escapeStatementHtml(s.type)}</span>
            </td>
            <td class="vs-mono">${escapeStatementHtml(s.currency)}</td>
            <td class="vs-right vs-mono">${escapeStatementHtml(formatBankAmount(s.openingBalance, s.currency))}</td>
            <td class="vs-right vs-mono vs-pos">${escapeStatementHtml(formatBankAmount(s.totalCredits, s.currency, { showPlus: true }))}</td>
            <td class="vs-right vs-mono vs-neg">${escapeStatementHtml(
              s.totalDebits > 0 ? `-${formatBankAmount(s.totalDebits, s.currency)}` : formatBankAmount(0, s.currency)
            )}</td>
            <td class="vs-right vs-mono"><strong>${escapeStatementHtml(formatBankAmount(s.closingBalance, s.currency))}</strong></td>
            <td class="vs-right vs-mono">${s.entryCount}</td>
          </tr>
        `
          )
          .join('')}
      </tbody>
    </table>
  `;

  const categorySummaryHtml = model.includeCategories
    ? `
      <div class="vs-section-title vs-display">Personal Spend by Category</div>
      <div class="vs-cat-grid">
        ${model.categoryBreakdown
          .slice(0, 9)
          .map(
            (cat) => `
          <div class="vs-cat-chip">
            <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              ${renderIconSvgHtml(cat.icon, { size: 13 })}<strong>${escapeStatementHtml(cat.name)}</strong>
              <span class="vs-muted">(${cat.count})</span>
            </span>
            <span class="vs-mono" style="white-space:nowrap;font-weight:700;">
              ${escapeStatementHtml(formatBankAmount(cat.total, cat.currency))}
              <span class="vs-muted" style="font-weight:600;">${cat.sharePct}%</span>
            </span>
          </div>
        `
          )
          .join('')}
      </div>
    `
    : '';

  let ledgerHtml = '';
  if (model.layoutMode === 'combined' && model.selectedCount > 1) {
    const showRunning = model.isSingleCurrency && model.currencyTotals.length === 1;
    const singleCurrency = model.currencyTotals[0];
    ledgerHtml = `
      <div class="vs-section-title vs-display">Combined Transaction Ledger (${model.totalMatchedCount})</div>
      <table class="vs-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Account</th>
            <th>Description</th>
            <th class="vs-right">Debit</th>
            <th class="vs-right">Credit</th>
            ${showRunning ? '<th class="vs-right">Balance</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${
            showRunning
              ? `<tr class="vs-band-row">
                  <td colspan="${showRunning ? 5 : 4}">Opening Balance (${escapeStatementHtml(model.periodText)})</td>
                  <td class="vs-right vs-mono">${escapeStatementHtml(formatBankAmount(singleCurrency.openingBalance, singleCurrency.currency))}</td>
                </tr>`
              : ''
          }
          ${
            model.combinedRows.length === 0
              ? `<tr><td colspan="${showRunning ? 6 : 5}" class="vs-muted" style="text-align:center;padding:18px;">No transactions recorded in this statement period.</td></tr>`
              : model.combinedRows
                  .map(
                    (row) => `
                  <tr>
                    <td class="vs-mono" style="white-space:nowrap;">
                      <strong>${escapeStatementHtml(row.dateLabel)}</strong>
                      ${row.timeLabel ? `<div class="vs-muted" style="font-size:9.5px;">${escapeStatementHtml(row.timeLabel)}</div>` : ''}
                    </td>
                    <td>
                      <span class="vs-dot" style="background:${sanitizeCssColor(row.accountColor)}"></span>
                      <span>${escapeStatementHtml(row.accountLabel)}</span>
                    </td>
                    <td>
                      <strong>${row.icon ? renderIconSvgHtml(row.icon, { size: 13, fallback: '' }) : ''}${escapeStatementHtml(row.title)}</strong>
                      <span class="vs-badge" style="margin-left:5px;">${escapeStatementHtml(row.typeLabel)}</span>
                      ${row.details ? `<div class="vs-muted" style="font-size:10px;margin-top:1.5px;">${escapeStatementHtml(row.details)}</div>` : ''}
                    </td>
                    <td class="vs-right vs-mono ${row.debit > 0 ? 'vs-neg' : 'vs-muted'}">
                      ${row.debit > 0 ? escapeStatementHtml(formatBankAmount(row.debit, row.currency)) : row.isInternalTransfer ? escapeStatementHtml(row.internalAmountText) : '—'}
                    </td>
                    <td class="vs-right vs-mono ${row.credit > 0 ? 'vs-pos' : 'vs-muted'}">
                      ${row.credit > 0 ? escapeStatementHtml(formatBankAmount(row.credit, row.currency)) : '—'}
                    </td>
                    ${
                      showRunning
                        ? `<td class="vs-right vs-mono"><strong>${escapeStatementHtml(formatBankAmount(row.runningBalance, row.currency))}</strong></td>`
                        : ''
                    }
                  </tr>
                `
                  )
                  .join('')
          }
          ${
            showRunning
              ? `<tr class="vs-band-row">
                  <td colspan="5">Closing Balance</td>
                  <td class="vs-right vs-mono">${escapeStatementHtml(formatBankAmount(singleCurrency.closingBalance, singleCurrency.currency))}</td>
                </tr>`
              : ''
          }
        </tbody>
      </table>
    `;
  } else {
    ledgerHtml = model.accountStatements
      .map(
        (acct) => `
      <div>
        <div class="vs-acct-banner" style="border-left-color:${sanitizeCssColor(acct.color)}">
          <div>
            <strong class="vs-display" style="font-size:13px;">${renderIconSvgHtml(acct.icon || 'credit-card', { size: 14 })}${escapeStatementHtml(acct.name)}</strong>
            <span class="vs-muted" style="font-size:11px;"> · ${escapeStatementHtml(acct.type)} · ${escapeStatementHtml(acct.currency)}</span>
          </div>
          <div class="vs-mono" style="font-size:11px;">
            <span class="vs-muted">Open</span> <strong>${escapeStatementHtml(formatBankAmount(acct.openingBalance, acct.currency))}</strong>
            <span class="vs-muted" style="margin:0 5px;">→</span>
            <span class="vs-muted">Close</span> <strong>${escapeStatementHtml(formatBankAmount(acct.closingBalance, acct.currency))}</strong>
          </div>
        </div>
        <table class="vs-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Description</th>
              <th class="vs-right">Debit</th>
              <th class="vs-right">Credit</th>
              <th class="vs-right">Balance</th>
            </tr>
          </thead>
          <tbody>
            <tr class="vs-band-row">
              <td colspan="4">Opening Balance</td>
              <td class="vs-right vs-mono">${escapeStatementHtml(formatBankAmount(acct.openingBalance, acct.currency))}</td>
            </tr>
            ${
              acct.rows.length === 0
                ? `<tr><td colspan="5" class="vs-muted" style="text-align:center;padding:14px;">No activity for this account during ${escapeStatementHtml(model.periodText)}.</td></tr>`
                : acct.rows
                    .map(
                      (row) => `
                    <tr>
                      <td class="vs-mono" style="white-space:nowrap;">
                        <strong>${escapeStatementHtml(row.dateLabel)}</strong>
                        ${row.timeLabel ? `<div class="vs-muted" style="font-size:9.5px;">${escapeStatementHtml(row.timeLabel)}</div>` : ''}
                      </td>
                      <td>
                        <strong>${row.icon ? renderIconSvgHtml(row.icon, { size: 13, fallback: '' }) : ''}${escapeStatementHtml(row.title)}</strong>
                        <span class="vs-badge" style="margin-left:5px;">${escapeStatementHtml(row.typeLabel)}</span>
                        ${row.details ? `<div class="vs-muted" style="font-size:10px;margin-top:1.5px;">${escapeStatementHtml(row.details)}</div>` : ''}
                      </td>
                      <td class="vs-right vs-mono ${row.debit > 0 ? 'vs-neg' : 'vs-muted'}">${
                        row.debit > 0 ? escapeStatementHtml(formatBankAmount(row.debit, row.currency)) : '—'
                      }</td>
                      <td class="vs-right vs-mono ${row.credit > 0 ? 'vs-pos' : 'vs-muted'}">${
                        row.credit > 0 ? escapeStatementHtml(formatBankAmount(row.credit, row.currency)) : '—'
                      }</td>
                      <td class="vs-right vs-mono"><strong>${escapeStatementHtml(formatBankAmount(row.runningBalance, row.currency))}</strong></td>
                    </tr>
                  `
                    )
                    .join('')
            }
            <tr class="vs-band-row">
              <td colspan="4">Closing Balance</td>
              <td class="vs-right vs-mono">${escapeStatementHtml(formatBankAmount(acct.closingBalance, acct.currency))}</td>
            </tr>
          </tbody>
        </table>
      </div>
    `
      )
      .join('');
  }

  return `
    <div class="vs-doc">
      <div class="vs-header">
        <div class="vs-brand">
          ${BRAND_LOGO_MARK_SVG}
          <div>
            <h1 class="vs-brand-title vs-display">Tolv Statement</h1>
            <p class="vs-brand-sub">${escapeStatementHtml(model.title)}${
              model.ownerEmail ? ` · ${escapeStatementHtml(model.ownerEmail)}` : ''
            }</p>
          </div>
        </div>
        <div class="vs-meta-box">
          <div class="vs-meta-row">
            <span class="vs-meta-label">Period</span>
            <span class="vs-meta-val">${escapeStatementHtml(model.periodLabel)}</span>
          </div>
          <div class="vs-meta-row">
            <span class="vs-meta-label">Dates</span>
            <span class="vs-meta-val vs-mono">${escapeStatementHtml(model.periodText)}</span>
          </div>
          <div class="vs-meta-row">
            <span class="vs-meta-label">Accounts</span>
            <span class="vs-meta-val">${acctNamesPreview}</span>
          </div>
          <div class="vs-meta-row">
            <span class="vs-meta-label">Generated</span>
            <span class="vs-meta-val">${escapeStatementHtml(model.generatedAt)}</span>
          </div>
        </div>
      </div>

      ${currencyCardsHtml}
      ${accountSummaryTableHtml}
      ${categorySummaryHtml}
      ${ledgerHtml}

      <div class="vs-footer">
        <span>Generated by Tolv Ledger · Cash debits/credits match account balances; split expenses note personal share.</span>
        <span class="vs-mono">${model.totalMatchedCount} transaction${model.totalMatchedCount === 1 ? '' : 's'}</span>
      </div>
    </div>
  `;
}

/**
 * Wraps statement body markup in a complete standalone printable HTML5 document
 * suitable for downloading, emailing, archival, or offline Save-as-PDF printing.
 */
export function buildStatementHtml(model) {
  const filename = buildStatementFilename(model);
  const bodyMarkup = buildStatementBodyMarkup(model);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeStatementHtml(filename)}</title>
  <style>${STATEMENT_PRINT_CSS}</style>
</head>
<body style="margin:0;background:#ffffff;color:#0F172A;">
  <div class="vs-toolbar no-print">
    <span style="font-family:system-ui,sans-serif;font-size:12px;color:#475569;font-weight:600;">
      Print-ready Tolv statement · Use browser Print → Save as PDF
    </span>
    <button type="button" class="vs-print-btn" onclick="window.print()">Print / Save PDF</button>
  </div>
  ${bodyMarkup}
</body>
</html>`;
}
