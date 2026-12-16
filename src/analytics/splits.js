import { DEFAULT_RATES_USD, convertCurrencyAmount, getCurrencyMeta, normalizeCurrencyCode } from '../currencies.js';

/** Resolve the numeric amount from a currency bucket (`amount` or `pendingOwed`). */
export function getCurrencyBucketAmount(entry) {
  return Number(entry?.amount ?? entry?.pendingOwed ?? 0) || 0;
}

export function roundMoney(value, decimals = 2) {
  const num = Number(value) || 0;
  const factor = 10 ** decimals;
  const sign = num < 0 ? -1 : 1;
  const rounded = (sign * Math.round((Math.abs(num) + Number.EPSILON) * factor)) / factor;
  return rounded === 0 ? 0 : rounded;
}

export function isSettlementTx(tx) {
  return Boolean(tx?.split_parent_id);
}

export function isSplitExpense(tx) {
  if (tx?.type !== 'expense') return false;
  if (tx.my_share === null || tx.my_share === undefined || tx.my_share === '') return false;
  const amount = Number(tx.amount);
  const share = Number(tx.my_share);
  return Number.isFinite(amount) && Number.isFinite(share) && share >= 0 && share < amount;
}

export function getPersonalExpenseAmount(tx, decimals = 3) {
  if (tx?.type !== 'expense') return 0;
  const amount = Math.max(0, Number(tx.amount) || 0);
  if (tx.my_share !== null && tx.my_share !== undefined && tx.my_share !== '') {
    const share = Number(tx.my_share);
    if (Number.isFinite(share)) return roundMoney(Math.max(0, Math.min(amount, share)), decimals);
  }
  return roundMoney(amount, decimals);
}

export function computeSplitShareFromPreset(amount, splitState, currencyCode = null) {
  const decimals = currencyCode ? getCurrencyMeta(currencyCode).decimals : 2;
  const total = roundMoney(amount, decimals);
  if (!splitState?.enabled || total <= 0) {
    return { isSplit: false, myShare: total, owed: 0, invalid: false };
  }

  if (splitState.mode === 'owed') {
    return { isSplit: true, myShare: 0, owed: total, invalid: false };
  }

  if (splitState.mode === 'custom') {
    const raw = String(splitState.customShare ?? '').trim();
    if (raw === '') {
      return { isSplit: false, myShare: total, owed: 0, invalid: true };
    }
    const parsed = Number(raw);
    const rounded = roundMoney(parsed, decimals);
    const invalid = !Number.isFinite(parsed) || rounded < 0 || rounded >= total;
    return {
      isSplit: !invalid && rounded < total,
      myShare: invalid ? total : rounded,
      owed: invalid ? 0 : roundMoney(total - rounded, decimals),
      invalid
    };
  }

  const divisor = Math.max(2, Math.min(99, Math.floor(Number(splitState.divisor) || 2)));
  const myShare = roundMoney(total / divisor, decimals);
  const owed = roundMoney(Math.max(0, total - myShare), decimals);
  return {
    isSplit: myShare < total && owed > 0,
    myShare,
    owed,
    invalid: false
  };
}

export function computeClearedMyShare(tx, totalSettledAmount = 0, currencyCode = 'INR') {
  const code = normalizeCurrencyCode(currencyCode || tx?.currency, 'INR');
  const decimals = getCurrencyMeta(code).decimals;
  const total = roundMoney(Math.max(0, Number(tx?.amount) || 0), decimals);
  const settled = roundMoney(Math.min(total, Math.max(0, Number(totalSettledAmount) || 0)), decimals);
  const prevMyShare = getPersonalExpenseAmount(tx, decimals);
  const nextMyShare = roundMoney(Math.max(0, total - settled), decimals);
  const absorbedAmount = roundMoney(Math.max(0, nextMyShare - prevMyShare), decimals);
  return {
    total,
    settled,
    prevMyShare,
    nextMyShare,
    absorbedAmount
  };
}

export function allocatePersonSettlement(pendingSplits = [], totalPayback = 0, currencyCode = 'INR') {
  const code = normalizeCurrencyCode(currencyCode, 'INR');
  const decimals = getCurrencyMeta(code).decimals;
  const requested = roundMoney(Math.max(0, Number(totalPayback) || 0), decimals);

  const ordered = [...pendingSplits]
    .filter((item) => item?.tx && (Number(item.pendingOwed) || 0) > 0)
    .sort((a, b) => {
      const tsA = Date.parse(a.tx.created_at || '') || 0;
      const tsB = Date.parse(b.tx.created_at || '') || 0;
      return tsA - tsB;
    });

  let remainingToApply = requested;
  let totalApplied = 0;
  let totalRemaining = 0;

  const allocations = ordered.map((item) => {
    const pendingOwed = roundMoney(Math.max(0, Number(item.pendingOwed) || 0), decimals);
    const settledBefore = roundMoney(Math.max(0, Number(item.settledAmount) || 0), decimals);
    const paybackAmount = roundMoney(Math.min(remainingToApply, pendingOwed), decimals);
    remainingToApply = roundMoney(Math.max(0, remainingToApply - paybackAmount), decimals);
    totalApplied = roundMoney(totalApplied + paybackAmount, decimals);

    const remainingOwed = roundMoney(Math.max(0, pendingOwed - paybackAmount), decimals);
    totalRemaining = roundMoney(totalRemaining + remainingOwed, decimals);

    const cleared = computeClearedMyShare(item.tx, roundMoney(settledBefore + paybackAmount, decimals), code);
    return {
      tx: item.tx,
      pendingOwed,
      settledBefore,
      paybackAmount,
      remainingOwed,
      nextMyShareIfCleared: cleared.nextMyShare,
      absorbedIfCleared: cleared.absorbedAmount
    };
  });

  return {
    totalRequested: requested,
    totalApplied,
    totalRemaining,
    allocations
  };
}

export function parseShortcutCategoryTag(rawNote) {
  const text = String(rawNote || '');
  if (!text || text.indexOf('[') === -1 || !text.toLowerCase().includes('[cat:')) {
    return { cleanNote: text, tagCategoryName: null };
  }
  const match = text.match(/\[cat:([^\]]+)\]/i);
  if (!match) return { cleanNote: text, tagCategoryName: null };
  return {
    cleanNote: text.replace(/\[cat:[^\]]+\]/gi, '').replace(/\s+/g, ' ').trim(),
    tagCategoryName: match[1].trim()
  };
}

export function parseSplitWithTag(rawNote) {
  const text = String(rawNote || '');
  if (!text || text.indexOf('[') === -1 || !text.toLowerCase().includes('[with:')) {
    return { cleanNote: text, splitWith: null };
  }
  const match = text.match(/\[with:([^\]]+)\]/i);
  if (!match) return { cleanNote: text, splitWith: null };
  const person = match[1].replace(/[[\]]/g, '').trim();
  return {
    cleanNote: text.replace(/\[with:[^\]]+\]/gi, '').replace(/\s+/g, ' ').trim(),
    splitWith: person || null
  };
}

function roundTransferPrecision(value) {
  return Math.round((Number(value) || 0) * 1000) / 1000;
}

export function parseTransferReceiveTag(rawNote) {
  const text = String(rawNote || '');
  if (!text || text.indexOf('[') === -1 || !text.toLowerCase().includes('[recv:')) {
    return { cleanNote: text, receiveAmount: null };
  }
  const match = text.match(/\[recv:([0-9]+(?:\.[0-9]+)?)\]/i);
  if (!match) return { cleanNote: text, receiveAmount: null };
  const parsed = Number(match[1]);
  return {
    cleanNote: text.replace(/\[recv:[^\]]+\]/gi, '').replace(/\s+/g, ' ').trim(),
    receiveAmount: Number.isFinite(parsed) && parsed > 0 ? roundTransferPrecision(parsed) : null
  };
}

export function getTransferReceiveAmount(tx) {
  const direct = Number(tx?.to_amount);
  if (Number.isFinite(direct) && direct > 0) return roundTransferPrecision(direct);
  const tagVal = parseTransferReceiveTag(tx?.note).receiveAmount;
  if (Number.isFinite(tagVal) && tagVal > 0) return tagVal;
  return roundTransferPrecision(Number(tx?.amount) || 0);
}

export function formatTransferNote(rawNote, receiveAmount) {
  const cleanNote = parseTransferReceiveTag(rawNote).cleanNote.trim();
  const numeric = Number(receiveAmount);
  if (!Number.isFinite(numeric) || numeric <= 0) return cleanNote;
  const tag = `[recv:${roundTransferPrecision(numeric)}]`;
  return cleanNote ? `${cleanNote} ${tag}` : tag;
}

export function parseNoteTags(rawNote) {
  const { cleanNote: withoutCat, tagCategoryName } = parseShortcutCategoryTag(rawNote);
  const { cleanNote: withoutSplit, splitWith } = parseSplitWithTag(withoutCat);
  const { cleanNote, receiveAmount } = parseTransferReceiveTag(withoutSplit);
  return { cleanNote, tagCategoryName, splitWith, receiveAmount };
}

export function formatNoteWithSplitTag(rawNote, splitWith) {
  const cleanNote = parseSplitWithTag(rawNote).cleanNote.trim();
  const cleanPerson = String(splitWith || '')
    .replace(/[[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
  if (!cleanPerson) return cleanNote;
  return cleanNote ? `${cleanNote} [with:${cleanPerson}]` : `[with:${cleanPerson}]`;
}

export function computeSplitSummary(transactions = [], wallets = [], homeCurrency = 'INR', fxRates = null) {
  const baseCurrency = normalizeCurrencyCode(homeCurrency, 'INR');
  const baseDecimals = getCurrencyMeta(baseCurrency).decimals;
  const activeRates = fxRates || DEFAULT_RATES_USD;
  const walletCurrencyById = new Map(
    (Array.isArray(wallets) ? wallets : []).map((w) => [w.id, normalizeCurrencyCode(w?.currency, baseCurrency)])
  );

  const parentCurrencyById = new Map();
  for (const tx of transactions) {
    if (!isSplitExpense(tx)) continue;
    parentCurrencyById.set(
      tx.id,
      normalizeCurrencyCode(tx.currency || walletCurrencyById.get(tx.wallet_id), baseCurrency)
    );
  }

  const settlementsByParentId = new Map();
  for (const tx of transactions) {
    if (!isSettlementTx(tx)) continue;
    const parentId = tx.split_parent_id;
    const parentCurr = parentCurrencyById.get(parentId);
    const hasExplicitSettlementCurr = Boolean(tx.currency) || walletCurrencyById.has(tx.wallet_id);
    if (parentCurr && hasExplicitSettlementCurr) {
      const settlementCurr = normalizeCurrencyCode(tx.currency || walletCurrencyById.get(tx.wallet_id), baseCurrency);
      if (settlementCurr !== parentCurr) continue;
    }
    const settleDecimals = parentCurr ? getCurrencyMeta(parentCurr).decimals : 3;
    const amount = roundMoney(Number(tx.amount) || 0, settleDecimals);
    let bucket = settlementsByParentId.get(parentId);
    if (!bucket) {
      bucket = { totalSettled: 0, items: [] };
      settlementsByParentId.set(parentId, bucket);
    }
    bucket.totalSettled = roundMoney(bucket.totalSettled + amount, settleDecimals);
    bucket.items.push(tx);
  }

  const splitInfoById = new Map();
  const personBuckets = new Map();
  const knownPeopleOrder = [];
  const knownPeopleSeen = new Set();
  const parentPersonByTxId = new Map();
  const pendingTotalByCurrencyMap = new Map();
  let pendingSplitCount = 0;

  for (const tx of transactions) {
    if (!isSplitExpense(tx)) continue;
    const txCurrency = normalizeCurrencyCode(tx.currency || walletCurrencyById.get(tx.wallet_id), baseCurrency);
    const txDecimals = getCurrencyMeta(txCurrency).decimals;
    const totalPaid = roundMoney(Number(tx.amount) || 0, txDecimals);
    const myShare = getPersonalExpenseAmount(tx, txDecimals);
    const originalOwed = roundMoney(Math.max(0, totalPaid - myShare), txDecimals);
    const bucket = settlementsByParentId.get(tx.id);
    const settledAmount = roundMoney(bucket?.totalSettled || 0, txDecimals);
    const pendingOwed = roundMoney(Math.max(0, originalOwed - settledAmount), txDecimals);
    const isSettled = pendingOwed <= 0;
    const splitWith = parseSplitWithTag(tx.note).splitWith;

    if (splitWith) {
      parentPersonByTxId.set(tx.id, splitWith);
      const personKey = splitWith.toLowerCase();
      if (!knownPeopleSeen.has(personKey)) {
        knownPeopleSeen.add(personKey);
        knownPeopleOrder.push(splitWith);
      }
      let pBucket = personBuckets.get(personKey);
      if (!pBucket) {
        pBucket = {
          key: personKey,
          name: splitWith,
          currency: txCurrency,
          totalOwed: 0,
          settledAmount: 0,
          pendingOwed: 0,
          pendingCount: 0,
          totalCount: 0,
          pendingTxIds: [],
          pendingTxIdsByCurrency: {},
          _currencyMap: new Map()
        };
        personBuckets.set(personKey, pBucket);
      }
      pBucket.totalOwed = roundMoney(pBucket.totalOwed + originalOwed, 3);
      pBucket.settledAmount = roundMoney(pBucket.settledAmount + Math.min(originalOwed, settledAmount), 3);
      pBucket.totalCount += 1;
      let cEntry = pBucket._currencyMap.get(txCurrency);
      if (!cEntry) {
        cEntry = { currency: txCurrency, totalOwed: 0, settledAmount: 0, pendingOwed: 0, pendingTxIds: [] };
        pBucket._currencyMap.set(txCurrency, cEntry);
      }
      cEntry.totalOwed = roundMoney(cEntry.totalOwed + originalOwed, txDecimals);
      cEntry.settledAmount = roundMoney(cEntry.settledAmount + Math.min(originalOwed, settledAmount), txDecimals);

      if (pendingOwed > 0) {
        pBucket.pendingCount += 1;
        pBucket.pendingTxIds.push(tx.id);
        cEntry.pendingOwed = roundMoney(cEntry.pendingOwed + pendingOwed, txDecimals);
        cEntry.pendingTxIds.push(tx.id);
        if (!pBucket.pendingTxIdsByCurrency[txCurrency]) pBucket.pendingTxIdsByCurrency[txCurrency] = [];
        pBucket.pendingTxIdsByCurrency[txCurrency].push(tx.id);
      }
    }

    if (pendingOwed > 0) {
      pendingSplitCount += 1;
      pendingTotalByCurrencyMap.set(
        txCurrency,
        roundMoney((pendingTotalByCurrencyMap.get(txCurrency) || 0) + pendingOwed, txDecimals)
      );
    }

    splitInfoById.set(tx.id, {
      currency: txCurrency,
      totalPaid,
      myShare,
      originalOwed,
      settledAmount,
      pendingOwed,
      isSettled,
      splitWith: splitWith || null,
      settlements: bucket?.items || []
    });
  }

  const personBalances = Array.from(personBuckets.values())
    .map(({ _currencyMap, ...rest }) => {
      const byCurrency = Array.from(_currencyMap.values());
      const pendingByCurrency = byCurrency
        .filter((c) => c.pendingOwed > 0)
        .map((c) => ({ ...c, amount: c.pendingOwed }));
      const totalOwedHome = roundMoney(
        byCurrency.reduce(
          (sum, c) => sum + convertCurrencyAmount(c.totalOwed, c.currency, baseCurrency, activeRates),
          0
        ),
        baseDecimals
      );
      const settledAmountHome = roundMoney(
        byCurrency.reduce(
          (sum, c) => sum + convertCurrencyAmount(c.settledAmount, c.currency, baseCurrency, activeRates),
          0
        ),
        baseDecimals
      );
      const pendingOwedHome = roundMoney(
        pendingByCurrency.reduce(
          (sum, c) => sum + convertCurrencyAmount(c.pendingOwed, c.currency, baseCurrency, activeRates),
          0
        ),
        baseDecimals
      );
      const primaryCurrency = pendingByCurrency[0]?.currency || byCurrency[0]?.currency || rest.currency;
      return {
        ...rest,
        currency: primaryCurrency,
        totalOwed: totalOwedHome,
        settledAmount: settledAmountHome,
        pendingOwed: pendingOwedHome,
        byCurrency,
        pendingByCurrency
      };
    })
    .sort((a, b) => b.pendingOwed - a.pendingOwed || b.totalOwed - a.totalOwed || a.name.localeCompare(b.name));

  const pendingByCurrency = Array.from(pendingTotalByCurrencyMap.entries()).map(([currency, amount]) => ({
    currency,
    amount
  }));
  const totalPendingOwed = roundMoney(
    pendingByCurrency.reduce(
      (sum, entry) => sum + convertCurrencyAmount(entry.amount, entry.currency, baseCurrency, activeRates),
      0
    ),
    baseDecimals
  );

  return {
    settlementsByParentId,
    splitInfoById,
    personBalances,
    knownSplitPeople: knownPeopleOrder.slice(0, 12),
    parentPersonByTxId,
    totalPendingOwed,
    currency: baseCurrency,
    pendingByCurrency,
    pendingSplitCount
  };
}
