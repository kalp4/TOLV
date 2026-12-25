import { WALLET_COLORS, CHART_COLORS } from '../constants.js';
import { formatCurrencyAmount, getCurrencyMeta, normalizeCurrencyCode } from '../currencies.js';
import {
  MS_PER_DAY,
  endOfDay,
  resolvePeriodWindow,
  resolvePreviousPeriodWindow,
  startOfDay,
  utcDayIndex
} from './dateWindows.js';
import {
  getPersonalExpenseAmount,
  getTransferReceiveAmount,
  isSettlementTx,
  isSplitExpense,
  roundMoney
} from './splits.js';
import {
  buildBalanceTrajectory,
  buildCalendarHeatmap,
  buildCashFlowSankey,
  buildDualTrendBars,
  buildPaceSeries,
  buildTrendBars,
  computeZeroSpendStreaks,
  detectRecurringExpenses
} from './series.js';

const LEGACY_CATEGORY_HEXES = new Set([
  '#f43f5e', '#10b981', '#f59e0b', '#3b82f6', '#8b5cf6', '#06b6d4', '#ec4899',
  '#f26b5b', '#52b788', '#f4b942', '#5c9ead', '#9b7ede', '#e07a5f', '#e56b6f', '#d8cbb3'
]);
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const WEEKDAY_LABELS = { 0: 'Sun', 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat' };

const CATEGORY_COLOR_RULES = [
  [/food|drink|dining/, '#FF5470'],
  [/grocer/, '#22D38A'],
  [/transport|fuel|cab/, '#FFB800'],
  [/shop/, '#A78BFA'],
  [/entertain|movie/, '#F472B6'],
  [/bill|recharge/, '#38BDF8'],
  [/health|fitness/, '#FF7A2F'],
  [/income|allowance|salary|money\s*in/, '#22D38A']
];

export function getInitialSyncSession(cachedData) {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const storageKey = localStorage.key(i);
      if (storageKey && storageKey.startsWith('sb-') && storageKey.endsWith('-auth-token')) {
        const raw = localStorage.getItem(storageKey);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        const session = parsed?.currentSession || parsed?.session || parsed;
        if (session?.user?.id) return session;
      }
    }
  } catch {
    // Storage access may be restricted in private browsing contexts.
  }

  if (cachedData?.userId) {
    return {
      user: {
        id: cachedData.userId,
        email: cachedData.userEmail || '',
        user_metadata: cachedData.userMetadata || {}
      }
    };
  }

  return null;
}

export function hasOAuthParamsInUrl() {
  if (typeof window === 'undefined') return false;
  const searchParams = new URLSearchParams(window.location.search || '');
  const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
  return (
    searchParams.has('code') ||
    searchParams.has('error') ||
    hashParams.has('access_token') ||
    hashParams.has('error_description')
  );
}

export function cleanCategoryString(value) {
  return String(value || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .trim()
    .toLowerCase();
}

export function findMatchingCategoryObj(categoryName, categories, preferredType = null) {
  if (!categoryName || !Array.isArray(categories) || categories.length === 0) return null;

  const matchInPool = (pool) => {
    const rawTarget = String(categoryName).trim().toLowerCase();
    const exactRawMatch = pool.find(
      (category) => String(category?.name || '').trim().toLowerCase() === rawTarget
    );
    if (exactRawMatch) return exactRawMatch;

    const normalizedTarget = cleanCategoryString(categoryName);
    if (!normalizedTarget) return null;

    const exactNormalized = pool.find((category) => cleanCategoryString(category.name) === normalizedTarget);
    if (exactNormalized) return exactNormalized;

    return (
      pool.find((category) => {
        const candidate = cleanCategoryString(category.name);
        return candidate && (candidate.includes(normalizedTarget) || normalizedTarget.includes(candidate));
      }) || null
    );
  };

  if (preferredType === 'expense' || preferredType === 'income') {
    const typedPool = categories.filter((category) => category?.type === preferredType);
    if (typedPool.length > 0) {
      const typedMatch = matchInPool(typedPool);
      if (typedMatch) return typedMatch;
    }
  }

  return matchInPool(categories);
}

export function getCategoryAccentColor(category, index = 0) {
  if (category?.color && !LEGACY_CATEGORY_HEXES.has(String(category.color).toLowerCase())) return category.color;
  const lowerName = String(category?.name || '').toLowerCase();
  const matchedRule = CATEGORY_COLOR_RULES.find(([pattern]) => pattern.test(lowerName));
  return matchedRule ? matchedRule[1] : CHART_COLORS[index % CHART_COLORS.length];
}

export function formatDisplayAmount(rawAmount, currencyCode = 'INR') {
  if (!rawAmount || rawAmount === '0') return '0';
  const locale = getCurrencyMeta(currencyCode).locale;
  const [integerDigits, decimalDigits] = String(rawAmount).split('.');
  const formattedInt = Number(integerDigits || 0).toLocaleString(locale);
  return decimalDigits !== undefined ? `${formattedInt}.${decimalDigits}` : formattedInt;
}

function resolveAnalyticsCurrencyScope({
  transactions = [],
  wallets = [],
  analyticsRange = 'week',
  customStartDate = '',
  customEndDate = '',
  currencyFilter = null,
  homeCurrency = 'INR',
  now = new Date()
}) {
  const activeWindow = resolvePeriodWindow(analyticsRange, customStartDate, customEndDate, now);
  const windowStartMs = activeWindow.start ? activeWindow.start.getTime() : null;
  const windowEndMs = activeWindow.end.getTime();
  const baseHomeCurrency = normalizeCurrencyCode(homeCurrency, 'INR');
  const walletCurrencyById = new Map(
    wallets.map((item) => [item.id, normalizeCurrencyCode(item?.currency, baseHomeCurrency)])
  );
  const getWalletCurrency = (wallet) => normalizeCurrencyCode(wallet?.currency, baseHomeCurrency);
  const getTxCurrency = (tx) => normalizeCurrencyCode(tx?.currency || walletCurrencyById.get(tx?.wallet_id), baseHomeCurrency);

  const currencyTotalsMap = new Map();
  const ensureCurrencyEntry = (code) => {
    const norm = normalizeCurrencyCode(code, baseHomeCurrency);
    let entry = currencyTotalsMap.get(norm);
    if (!entry) {
      const meta = getCurrencyMeta(norm);
      entry = {
        code: norm,
        symbol: meta.symbol,
        flag: meta.flag,
        name: meta.name,
        decimals: meta.decimals,
        balance: 0,
        spend: 0,
        income: 0
      };
      currencyTotalsMap.set(norm, entry);
    }
    return entry;
  };

  for (const w of wallets) {
    const entry = ensureCurrencyEntry(getWalletCurrency(w));
    entry.balance = roundMoney(entry.balance + (Number(w?.balance) || 0), entry.decimals);
  }

  for (let i = 0; i < transactions.length; i++) {
    const tx = transactions[i];
    if (!tx?.created_at) continue;
    const ts = Date.parse(tx.created_at);
    if (isNaN(ts)) continue;
    if (windowStartMs !== null && (ts < windowStartMs || ts > windowEndMs)) continue;
    const code = getTxCurrency(tx);
    const entry = ensureCurrencyEntry(code);
    if (tx.type === 'expense') {
      entry.spend = roundMoney(entry.spend + getPersonalExpenseAmount(tx, entry.decimals), entry.decimals);
    } else if (tx.type === 'income' && !isSettlementTx(tx)) {
      entry.income = roundMoney(entry.income + (Number(tx.amount) || 0), entry.decimals);
    }
  }

  if (currencyTotalsMap.size === 0) {
    ensureCurrencyEntry(baseHomeCurrency);
  }

  const availableCurrencies = Array.from(currencyTotalsMap.values()).sort((a, b) => {
    if (a.code === baseHomeCurrency && b.code !== baseHomeCurrency) return -1;
    if (b.code === baseHomeCurrency && a.code !== baseHomeCurrency) return 1;
    return (b.spend + b.income + Math.abs(b.balance)) - (a.spend + a.income + Math.abs(a.balance)) || a.code.localeCompare(b.code);
  });

  const normalizedFilter = currencyFilter ? normalizeCurrencyCode(currencyFilter, baseHomeCurrency) : null;
  const activeCurrency =
    normalizedFilter && currencyTotalsMap.has(normalizedFilter)
      ? normalizedFilter
      : availableCurrencies.find((c) => c.code === baseHomeCurrency && (c.spend > 0 || c.income > 0 || wallets.some((w) => getWalletCurrency(w) === c.code)))?.code ||
        availableCurrencies.find((c) => c.spend > 0 || c.income > 0)?.code ||
        availableCurrencies[0]?.code ||
        baseHomeCurrency;

  return {
    activeWindow,
    windowStartMs,
    windowEndMs,
    baseHomeCurrency,
    walletCurrencyById,
    getWalletCurrency,
    getTxCurrency,
    availableCurrencies,
    activeCurrency,
    activeCurrencyMeta: getCurrencyMeta(activeCurrency)
  };
}

/**
 * Lightweight period spend summary for KeypadTab's desktop Period Pulse card so saving
 * transactions off the Insights tab avoids running the full `computeAnalytics` pipeline.
 */
export function computePeriodPulseSummary({
  transactions = [],
  wallets = [],
  analyticsRange = 'week',
  customStartDate = '',
  customEndDate = '',
  currencyFilter = null,
  homeCurrency = 'INR'
}) {
  const now = new Date();
  const {
    activeWindow,
    windowStartMs,
    windowEndMs,
    getTxCurrency,
    availableCurrencies,
    activeCurrency,
    activeCurrencyMeta
  } = resolveAnalyticsCurrencyScope({
    transactions,
    wallets,
    analyticsRange,
    customStartDate,
    customEndDate,
    currencyFilter,
    homeCurrency,
    now
  });

  const activeEntry = availableCurrencies.find((c) => c.code === activeCurrency);
  const totalExpense = roundMoney(activeEntry?.spend || 0, activeCurrencyMeta.decimals);
  let effectiveDays = activeWindow.daysCount;

  if (!effectiveDays) {
    let minFilteredTs = Infinity;
    let maxFilteredTs = -Infinity;
    for (let i = 0; i < transactions.length; i++) {
      const tx = transactions[i];
      if (!tx?.created_at || getTxCurrency(tx) !== activeCurrency) continue;
      const ts = Date.parse(tx.created_at);
      if (isNaN(ts)) continue;
      if (windowStartMs !== null && (ts < windowStartMs || ts > windowEndMs)) continue;
      if (ts < minFilteredTs) minFilteredTs = ts;
      if (ts > maxFilteredTs) maxFilteredTs = ts;
    }
    if (minFilteredTs !== Infinity) {
      const start = startOfDay(new Date(minFilteredTs));
      const end = endOfDay(new Date(Math.max(maxFilteredTs, now.getTime())));
      effectiveDays = Math.max(1, Math.round((end.getTime() - start.getTime()) / MS_PER_DAY));
    } else {
      effectiveDays = 1;
    }
  } else if (analyticsRange === 'custom' && activeWindow.end.getTime() > now.getTime()) {
    effectiveDays = Math.max(1, utcDayIndex(endOfDay(now)) - utcDayIndex(activeWindow.start) + 1);
  }

  return {
    activeCurrency,
    windowLabel: activeWindow.label,
    totalExpense,
    dailyAvgExpense: totalExpense / Math.max(1, effectiveDays)
  };
}

/** Lightweight current-month home-currency category spend totals for SettingsTab budget bars. */
export function computeCurrentMonthCatTotals({
  transactions = [],
  wallets = [],
  resolveTxCategory,
  homeCurrency = 'INR'
}) {
  const now = new Date();
  const currentMonth = now.getMonth();
  const currentYear = now.getFullYear();
  const baseHome = normalizeCurrencyCode(homeCurrency, 'INR');
  const homeDecimals = getCurrencyMeta(baseHome).decimals;
  const walletCurrencyById = new Map(
    wallets.map((item) => [item.id, normalizeCurrencyCode(item?.currency, baseHome)])
  );
  const totals = {};

  for (let i = 0; i < transactions.length; i++) {
    const tx = transactions[i];
    if (tx?.type !== 'expense' || !tx.created_at) continue;
    const txDate = new Date(tx.created_at);
    if (isNaN(txDate.getTime())) continue;
    if (txDate.getMonth() !== currentMonth || txDate.getFullYear() !== currentYear) continue;
    const txCurr = normalizeCurrencyCode(tx.currency || walletCurrencyById.get(tx.wallet_id), baseHome);
    if (txCurr !== baseHome) continue;
    const personal = getPersonalExpenseAmount(tx, homeDecimals);
    if (personal <= 0) continue;
    const cat = resolveTxCategory ? resolveTxCategory(tx)?.category : null;
    const key = cat?.id || tx.category_id;
    if (key) totals[key] = roundMoney((totals[key] || 0) + personal, homeDecimals);
  }

  return totals;
}

export function computeAnalytics({
  transactions,
  categories,
  wallets,
  analyticsRange,
  customStartDate,
  customEndDate,
  resolveTxCategory,
  currencyFilter = null,
  homeCurrency = 'INR'
}) {
  const now = new Date();
  const currentMonth = now.getMonth();
  const currentYear = now.getFullYear();
  const daysInCurrentMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
  const monthElapsedPct = Math.round((now.getDate() / daysInCurrentMonth) * 100);
  const remainingDaysInMonth = Math.max(1, daysInCurrentMonth - now.getDate() + 1);

  const {
    activeWindow,
    windowStartMs,
    windowEndMs,
    baseHomeCurrency,
    walletCurrencyById,
    getWalletCurrency,
    getTxCurrency,
    availableCurrencies,
    activeCurrency,
    activeCurrencyMeta
  } = resolveAnalyticsCurrencyScope({
    transactions,
    wallets,
    analyticsRange,
    customStartDate,
    customEndDate,
    currencyFilter,
    homeCurrency,
    now
  });

  const previousWindow = resolvePreviousPeriodWindow(analyticsRange, activeWindow, now);
  const prevStartMs = previousWindow ? previousWindow.start.getTime() : null;
  const prevEndMs = previousWindow ? previousWindow.end.getTime() : null;
  const prevStartDayIdx = previousWindow ? utcDayIndex(previousWindow.start) : null;

  const categoryById = new Map(categories.map((item) => [item.id, item]));
  const walletById = new Map(wallets.map((item) => [item.id, item]));

  const activeDecimals = activeCurrencyMeta.decimals;
  const homeDecimals = getCurrencyMeta(baseHomeCurrency).decimals;
  const currencyFilteredWallets = wallets.filter((w) => getWalletCurrency(w) === activeCurrency);

  const filteredTx = [];
  const currentMonthCatTotals = {};
  const homeMonthCatTotals = {};
  const expenseEntries = [];
  const prevCategoryTotals = {};
  const prevDailyAmtByDayIdx = new Map();
  const allDailyByDayIdx = new Map();
  const netDeltaByDayIdx = new Map();
  const recurringGroups = new Map();
  const nowMs = now.getTime();
  const recurringWindowStartMs = nowMs - 190 * MS_PER_DAY;
  const periodDailyInfo = new Map();
  const periodDailyAmtByIdx = new Map();
  const activeDayIdxSet = new Set();

  let currentMonthTotalExpense = 0;
  let minFilteredTs = Infinity;
  let maxFilteredTs = -Infinity;
  let prevPeriodExpense = previousWindow ? 0 : null;
  let prevPeriodIncome = previousWindow ? 0 : null;

  let totalExpense = 0;
  let grossOutflow = 0;
  let totalIncome = 0;
  let totalSettledInPeriod = 0;
  let owedCreatedInPeriod = 0;
  let shortcutCount = 0;
  let shortcutExpenseAmount = 0;
  let appExpenseAmount = 0;
  let appCount = 0;
  let expenseCount = 0;
  let transferCount = 0;
  let transferVolume = 0;

  const categoryTotals = {};
  const categoryCounts = {};
  const categoryTopTx = {};
  const incomeCatTotals = {};
  const incomeCatCounts = {};
  const walletTotals = {};
  const walletFlows = {};
  const merchantMap = new Map();
  const expenseList = [];
  const expenseAmounts = [];
  const incomeEntries = [];
  const weekdayTotals = Array(7).fill(0);
  const weekdayCounts = Array(7).fill(0);

  const ensureWalletFlow = (walletId) => {
    if (!walletFlows[walletId]) {
      walletFlows[walletId] = { outflow: 0, personalSpend: 0, regularInflow: 0, settlementInflow: 0, transferIn: 0, transferOut: 0 };
    }
    return walletFlows[walletId];
  };

  for (const w of currencyFilteredWallets) {
    ensureWalletFlow(w.id);
  }

  const timeOfDayMap = {
    morning: { id: 'morning', label: 'Morning', sub: '6am–12pm', icon: 'sunrise', amount: 0, count: 0, color: '#FFB800' },
    afternoon: { id: 'afternoon', label: 'Afternoon', sub: '12pm–5pm', icon: 'sun', amount: 0, count: 0, color: '#FF7A2F' },
    evening: { id: 'evening', label: 'Evening', sub: '5pm–10pm', icon: 'sunset', amount: 0, count: 0, color: '#FF5470' },
    night: { id: 'night', label: 'Late Night', sub: '10pm–6am', icon: 'moon', amount: 0, count: 0, color: '#A78BFA' }
  };

  const microCut = activeCurrencyMeta.decimals === 0 ? 1000 : activeCurrency === 'INR' ? 100 : 15;
  const midCut = activeCurrencyMeta.decimals === 0 ? 5000 : activeCurrency === 'INR' ? 500 : 75;
  const microLabel = formatCurrencyAmount(microCut, activeCurrency, { maximumFractionDigits: 0 });
  const midLabel = formatCurrencyAmount(midCut, activeCurrency, { maximumFractionDigits: 0 });
  const ticketBuckets = {
    micro: { label: `Micro (< ${microLabel})`, count: 0, amount: 0, color: '#22D38A' },
    medium: { label: `Mid (${microLabel}–${midLabel})`, count: 0, amount: 0, color: '#FFB800' },
    large: { label: `Big (> ${midLabel})`, count: 0, amount: 0, color: '#FF5470' }
  };

  for (let i = 0; i < transactions.length; i++) {
    const tx = transactions[i];
    if (!tx?.created_at) continue;
    const txDate = new Date(tx.created_at);
    const ts = txDate.getTime();
    if (isNaN(ts)) continue;

    const txCurrency = getTxCurrency(tx);
    const destCurrency = tx.type === 'transfer' && tx.to_wallet_id
      ? normalizeCurrencyCode(walletCurrencyById.get(tx.to_wallet_id), baseHomeCurrency)
      : txCurrency;
    const isTransferInCurrency = tx.type === 'transfer' && (txCurrency === activeCurrency || destCurrency === activeCurrency);

    const isExpense = tx.type === 'expense';
    const personalAmount = isExpense ? getPersonalExpenseAmount(tx) : 0;
    const rawAmount = Number(tx.amount) || 0;
    const dayIdx = utcDayIndex(txDate);

    let resolvedResult = null;
    const getResolved = () => {
      if (!resolvedResult) resolvedResult = resolveTxCategory(tx);
      return resolvedResult;
    };

    if (isExpense && personalAmount > 0 && txCurrency === baseHomeCurrency && txDate.getMonth() === currentMonth && txDate.getFullYear() === currentYear) {
      const cat = getResolved().category;
      const key = cat?.id || tx.category_id;
      if (key) homeMonthCatTotals[key] = roundMoney((homeMonthCatTotals[key] || 0) + personalAmount, homeDecimals);
    }

    if (txCurrency !== activeCurrency && !isTransferInCurrency) continue;

    if (tx.type === 'transfer') {
      let txNet = 0;
      if (txCurrency === activeCurrency) txNet -= rawAmount;
      if (destCurrency === activeCurrency) txNet += getTransferReceiveAmount(tx);
      if (txNet !== 0) netDeltaByDayIdx.set(dayIdx, (netDeltaByDayIdx.get(dayIdx) || 0) + txNet);
    } else if (tx.type === 'income' && txCurrency === activeCurrency) {
      netDeltaByDayIdx.set(dayIdx, (netDeltaByDayIdx.get(dayIdx) || 0) + rawAmount);
    } else if (isExpense && txCurrency === activeCurrency) {
      netDeltaByDayIdx.set(dayIdx, (netDeltaByDayIdx.get(dayIdx) || 0) - rawAmount);
    }

    if (isExpense && personalAmount > 0 && txCurrency === activeCurrency) {
      let allBucket = allDailyByDayIdx.get(dayIdx);
      if (!allBucket) {
        allBucket = { amount: 0, count: 0 };
        allDailyByDayIdx.set(dayIdx, allBucket);
      }
      allBucket.amount += personalAmount;
      allBucket.count += 1;

      if (ts >= recurringWindowStartMs && ts <= nowMs) {
        const { category, cleanNote } = getResolved();
        const trimmed = String(cleanNote || '').trim();
        if (trimmed.length >= 2) {
          const rKey = `${trimmed.toLowerCase().replace(/\s+/g, ' ')}::${category?.id || 'none'}`;
          let rec = recurringGroups.get(rKey);
          if (!rec) {
            rec = {
              key: rKey,
              name: trimmed,
              icon: category?.icon || 'repeat',
              color: getCategoryAccentColor(category, recurringGroups.size),
              entries: []
            };
            recurringGroups.set(rKey, rec);
          }
          rec.entries.push({ ts, dayIdx, amount: personalAmount });
        }
      }
    }

    if (previousWindow && ts >= prevStartMs && ts <= prevEndMs && txCurrency === activeCurrency) {
      if (isExpense) {
        prevPeriodExpense += personalAmount;
        if (personalAmount > 0) {
          prevDailyAmtByDayIdx.set(dayIdx, (prevDailyAmtByDayIdx.get(dayIdx) || 0) + personalAmount);
          const cat = getResolved().category;
          const catKey = cat && categoryById.has(cat.id) ? cat.id : 'uncategorized';
          prevCategoryTotals[catKey] = (prevCategoryTotals[catKey] || 0) + personalAmount;
        }
      } else if (tx.type === 'income' && !isSettlementTx(tx)) {
        prevPeriodIncome += rawAmount;
      }
    }

    if (isExpense && personalAmount > 0 && txCurrency === activeCurrency && txDate.getMonth() === currentMonth && txDate.getFullYear() === currentYear) {
      currentMonthTotalExpense += personalAmount;
      const cat = getResolved().category;
      const key = cat?.id || tx.category_id;
      if (key) currentMonthCatTotals[key] = roundMoney((currentMonthCatTotals[key] || 0) + personalAmount, activeDecimals);
    }

    if (windowStartMs !== null && (ts < windowStartMs || ts > windowEndMs)) continue;

    filteredTx.push(tx);
    if (ts < minFilteredTs) minFilteredTs = ts;
    if (ts > maxFilteredTs) maxFilteredTs = ts;

    if (tx.source === 'shortcut') shortcutCount++;
    else appCount++;

    if (tx.type === 'transfer') {
      transferCount++;
      const receiveAmt = getTransferReceiveAmount(tx);
      if (txCurrency === activeCurrency) {
        transferVolume += rawAmount;
        if (tx.wallet_id) ensureWalletFlow(tx.wallet_id).transferOut += rawAmount;
      }
      if (destCurrency === activeCurrency) {
        if (txCurrency !== activeCurrency) transferVolume += receiveAmt;
        if (tx.to_wallet_id) ensureWalletFlow(tx.to_wallet_id).transferIn += receiveAmt;
      }
      continue;
    }

    if (tx.type === 'income') {
      if (isSettlementTx(tx)) {
        totalSettledInPeriod += rawAmount;
        if (tx.wallet_id) ensureWalletFlow(tx.wallet_id).settlementInflow += rawAmount;
      } else {
        totalIncome += rawAmount;
        incomeEntries.push({ ts, amount: rawAmount });
        if (tx.wallet_id) ensureWalletFlow(tx.wallet_id).regularInflow += rawAmount;
        const { category } = getResolved();
        const incKey = category && categoryById.has(category.id) ? category.id : 'uncategorized_income';
        incomeCatTotals[incKey] = (incomeCatTotals[incKey] || 0) + rawAmount;
        incomeCatCounts[incKey] = (incomeCatCounts[incKey] || 0) + 1;
      }
      continue;
    }

    if (!isExpense) continue;

    grossOutflow += rawAmount;
    if (tx.wallet_id) ensureWalletFlow(tx.wallet_id).outflow += rawAmount;

    if (isSplitExpense(tx)) {
      owedCreatedInPeriod += roundMoney(Math.max(0, rawAmount - personalAmount), activeDecimals);
    }

    if (personalAmount <= 0) continue;

    if (tx.source === 'shortcut') shortcutExpenseAmount += personalAmount;
    else appExpenseAmount += personalAmount;

    if (tx.wallet_id) ensureWalletFlow(tx.wallet_id).personalSpend += personalAmount;

    totalExpense += personalAmount;
    expenseCount++;
    expenseList.push(tx);
    expenseAmounts.push(personalAmount);
    expenseEntries.push({ ts, personalAmount });

    activeDayIdxSet.add(dayIdx);
    periodDailyAmtByIdx.set(dayIdx, (periodDailyAmtByIdx.get(dayIdx) || 0) + personalAmount);
    let dayBucket = periodDailyInfo.get(dayIdx);
    if (!dayBucket) {
      dayBucket = {
        dayIdx,
        ts,
        amount: 0,
        count: 0
      };
      periodDailyInfo.set(dayIdx, dayBucket);
    }
    dayBucket.amount += personalAmount;
    dayBucket.count += 1;

    const weekday = txDate.getDay();
    weekdayTotals[weekday] += personalAmount;
    weekdayCounts[weekday]++;

    const hour = txDate.getHours();
    const slotKey =
      hour >= 6 && hour < 12 ? 'morning' : hour >= 12 && hour < 17 ? 'afternoon' : hour >= 17 && hour < 22 ? 'evening' : 'night';
    timeOfDayMap[slotKey].amount += personalAmount;
    timeOfDayMap[slotKey].count++;

    const tierKey = personalAmount < microCut ? 'micro' : personalAmount <= midCut ? 'medium' : 'large';
    ticketBuckets[tierKey].count++;
    ticketBuckets[tierKey].amount += personalAmount;

    const { category, cleanNote } = getResolved();
    const categoryKey = category && categoryById.has(category.id) ? category.id : 'uncategorized';
    categoryTotals[categoryKey] = (categoryTotals[categoryKey] || 0) + personalAmount;
    categoryCounts[categoryKey] = (categoryCounts[categoryKey] || 0) + 1;
    if (!categoryTopTx[categoryKey]) categoryTopTx[categoryKey] = [];
    categoryTopTx[categoryKey].push(tx);

    if (tx.wallet_id) walletTotals[tx.wallet_id] = (walletTotals[tx.wallet_id] || 0) + personalAmount;

    const trimmedNote = String(cleanNote || '').trim();
    if (trimmedNote) {
      const mKey = trimmedNote.toLowerCase();
      let merchant = merchantMap.get(mKey);
      if (!merchant) {
        merchant = {
          key: mKey,
          name: trimmedNote,
          amount: 0,
          count: 0,
          categoryIcon: category?.icon || 'arrow-up-right',
          lastTs: ts
        };
        merchantMap.set(mKey, merchant);
      }
      merchant.amount += personalAmount;
      merchant.count += 1;
      if (ts > merchant.lastTs) {
        merchant.lastTs = ts;
        merchant.name = trimmedNote;
      }
    }
  }

  let effectiveDays = activeWindow.daysCount;
  let periodStartDate = activeWindow.start;
  let periodEndDate = activeWindow.end;

  if (!effectiveDays) {
    if (minFilteredTs !== Infinity) {
      periodStartDate = startOfDay(new Date(minFilteredTs));
      periodEndDate = endOfDay(new Date(Math.max(maxFilteredTs, now.getTime())));
      effectiveDays = Math.max(1, Math.round((periodEndDate.getTime() - periodStartDate.getTime()) / MS_PER_DAY));
    } else {
      effectiveDays = 1;
      periodStartDate = startOfDay(now);
      periodEndDate = endOfDay(now);
    }
  }

  const hasFilteredSpan = analyticsRange !== 'all' || minFilteredTs !== Infinity;
  const startDayIdx = utcDayIndex(periodStartDate);
  const streakEndDate = periodEndDate.getTime() > now.getTime() ? endOfDay(now) : periodEndDate;
  const endDayIdx = utcDayIndex(streakEndDate);
  if (analyticsRange === 'custom' && periodEndDate.getTime() > now.getTime()) {
    effectiveDays = Math.max(1, endDayIdx - startDayIdx + 1);
  }

  totalExpense = roundMoney(totalExpense, activeDecimals);
  grossOutflow = roundMoney(grossOutflow, activeDecimals);
  totalIncome = roundMoney(totalIncome, activeDecimals);
  totalSettledInPeriod = roundMoney(totalSettledInPeriod, activeDecimals);
  owedCreatedInPeriod = roundMoney(owedCreatedInPeriod, activeDecimals);
  transferVolume = roundMoney(transferVolume, activeDecimals);
  currentMonthTotalExpense = roundMoney(currentMonthTotalExpense, activeDecimals);

  let expenseDeltaPct = null;
  let incomeDeltaPct = null;
  let netFlowDelta = null;
  if (previousWindow) {
    if (prevPeriodExpense > 0) expenseDeltaPct = Math.round(((totalExpense - prevPeriodExpense) / prevPeriodExpense) * 100);
    if (prevPeriodIncome > 0) incomeDeltaPct = Math.round(((totalIncome - prevPeriodIncome) / prevPeriodIncome) * 100);
    prevPeriodExpense = roundMoney(prevPeriodExpense, activeDecimals);
    prevPeriodIncome = roundMoney(prevPeriodIncome, activeDecimals);
    netFlowDelta = roundMoney((totalIncome - totalExpense) - (prevPeriodIncome - prevPeriodExpense), activeDecimals);
  }

  const dailyAvgExpense = totalExpense / Math.max(1, effectiveDays);
  const projectedMonthSpend = roundMoney(dailyAvgExpense * daysInCurrentMonth, activeDecimals);
  const savingsRate = totalIncome > 0 ? Math.round(((totalIncome - totalExpense) / totalIncome) * 100) : null;

  const totalLiquidBalance = roundMoney(
    currencyFilteredWallets.reduce((sum, w) => sum + (Number(w?.balance) || 0), 0),
    activeDecimals
  );
  const cashRunwayDays = dailyAvgExpense > 0 && totalLiquidBalance > 0 ? Math.round(totalLiquidBalance / dailyAvgExpense) : null;

  const sortedAmounts = [...expenseAmounts].sort((a, b) => a - b);
  const avgTicket = expenseCount > 0 ? roundMoney(totalExpense / expenseCount, activeDecimals) : 0;
  let medianTicket = 0;
  let p90Ticket = 0;
  let paretoTop20PctShare = 0;
  if (sortedAmounts.length > 0) {
    const mid = Math.floor(sortedAmounts.length / 2);
    medianTicket = roundMoney(
      sortedAmounts.length % 2 === 1 ? sortedAmounts[mid] : (sortedAmounts[mid - 1] + sortedAmounts[mid]) / 2,
      activeDecimals
    );
    p90Ticket = roundMoney(
      sortedAmounts[Math.min(sortedAmounts.length - 1, Math.floor(sortedAmounts.length * 0.9))],
      activeDecimals
    );
    if (totalExpense > 0) {
      const topCount = Math.max(1, Math.ceil(sortedAmounts.length * 0.2));
      let topSum = 0;
      for (let idx = sortedAmounts.length - topCount; idx < sortedAmounts.length; idx++) {
        topSum += sortedAmounts[idx];
      }
      paretoTop20PctShare = Math.min(100, Math.round((topSum / totalExpense) * 100));
    }
  }

  const activeSpendDays = activeDayIdxSet.size;
  const elapsedSpanDays = endDayIdx < startDayIdx ? 0 : effectiveDays;
  const noSpendDays = Math.max(0, elapsedSpanDays - activeSpendDays);
  const noSpendPct = Math.round((noSpendDays / Math.max(1, effectiveDays)) * 100);
  const { longestNoSpendStreak, currentNoSpendStreak } = computeZeroSpendStreaks(activeDayIdxSet, startDayIdx, endDayIdx);

  let peakSingleDay = null;
  for (const dayInfo of periodDailyInfo.values()) {
    if (!peakSingleDay || dayInfo.amount > peakSingleDay.amount) {
      peakSingleDay = dayInfo;
    }
  }
  if (peakSingleDay) {
    peakSingleDay = {
      dayIdx: peakSingleDay.dayIdx,
      dateLabel: new Date(peakSingleDay.ts).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }),
      amount: roundMoney(peakSingleDay.amount, activeDecimals),
      count: peakSingleDay.count
    };
  }

  const trendBars = buildTrendBars(expenseEntries, periodStartDate, periodEndDate, effectiveDays, now, activeDecimals);
  const dualTrendBars = buildDualTrendBars(
    expenseEntries,
    incomeEntries,
    periodStartDate,
    periodEndDate,
    effectiveDays,
    now,
    activeDecimals
  );
  const maxTrendSpend = Math.max(...trendBars.map((bar) => bar.amount), 1);
  const maxDualTrendVal = Math.max(...dualTrendBars.map((bar) => Math.max(bar.spend, bar.income)), 1);
  const trendAvg = trendBars.reduce((sum, bar) => sum + bar.amount, 0) / Math.max(1, trendBars.length);

  const balanceTrajectory = buildBalanceTrajectory(
    netDeltaByDayIdx,
    totalLiquidBalance,
    startDayIdx,
    endDayIdx,
    activeDecimals
  );
  const recurringSummary = detectRecurringExpenses(recurringGroups, nowMs, activeDecimals);

  const totalDaysInScope = analyticsRange === 'month' ? daysInCurrentMonth : Math.max(1, endDayIdx - startDayIdx + 1);
  const paceSeries = buildPaceSeries(
    periodDailyAmtByIdx,
    prevDailyAmtByDayIdx,
    startDayIdx,
    endDayIdx,
    prevStartDayIdx,
    totalDaysInScope,
    activeDecimals
  );
  const calendarHeatmap = buildCalendarHeatmap(allDailyByDayIdx, now, activeDecimals);

  const maxDowSpend = Math.max(...weekdayTotals, 1);
  const dowBreakdown = WEEKDAY_ORDER.map((dayNum) => ({
    dayNum,
    label: WEEKDAY_LABELS[dayNum],
    amount: roundMoney(weekdayTotals[dayNum], activeDecimals),
    count: weekdayCounts[dayNum],
    pctOfMax: Math.round((weekdayTotals[dayNum] / maxDowSpend) * 100),
    sharePct: totalExpense > 0 ? Math.round((weekdayTotals[dayNum] / totalExpense) * 100) : 0
  }));
  const peakDow = [...dowBreakdown].sort((a, b) => b.amount - a.amount)[0] || null;

  const weekdayAmount = weekdayTotals[1] + weekdayTotals[2] + weekdayTotals[3] + weekdayTotals[4] + weekdayTotals[5];
  const weekdayCount = weekdayCounts[1] + weekdayCounts[2] + weekdayCounts[3] + weekdayCounts[4] + weekdayCounts[5];
  const weekendAmount = weekdayTotals[0] + weekdayTotals[6];
  const weekendCount = weekdayCounts[0] + weekdayCounts[6];
  const spanDaysForDow = Math.max(0, endDayIdx - startDayIdx + 1);
  const fullWeeksForDow = Math.floor(spanDaysForDow / 7);
  const remDaysForDow = spanDaysForDow % 7;
  let actualWeekdays = fullWeeksForDow * 5;
  let actualWeekendDays = fullWeeksForDow * 2;
  const startDowForAvg = periodStartDate.getDay();
  for (let r = 0; r < remDaysForDow; r++) {
    const dow = (startDowForAvg + r) % 7;
    if (dow === 0 || dow === 6) actualWeekendDays += 1;
    else actualWeekdays += 1;
  }
  const weekdayDailyAvg = actualWeekdays > 0 ? roundMoney(weekdayAmount / actualWeekdays, activeDecimals) : 0;
  const weekendDailyAvg = actualWeekendDays > 0 ? roundMoney(weekendAmount / actualWeekendDays, activeDecimals) : 0;
  const weekendVsWeekday = {
    weekdayAmount: roundMoney(weekdayAmount, activeDecimals),
    weekdayCount,
    weekdayDailyAvg,
    weekendAmount: roundMoney(weekendAmount, activeDecimals),
    weekendCount,
    weekendDailyAvg,
    weekendRatio: weekdayDailyAvg > 0 ? +(weekendDailyAvg / weekdayDailyAvg).toFixed(1) : null
  };

  const timeOfDayBreakdown = Object.values(timeOfDayMap).map((slot) => ({
    ...slot,
    amount: roundMoney(slot.amount, activeDecimals),
    pct: totalExpense > 0 ? Math.round((slot.amount / totalExpense) * 100) : 0
  }));
  const peakTimeSlot = [...timeOfDayBreakdown].sort((a, b) => b.amount - a.amount)[0] || null;

  const categoryBreakdown = Object.keys(categoryTotals)
    .map((categoryId, index) => {
      const cat = categoryById.get(categoryId);
      const amount = roundMoney(categoryTotals[categoryId], activeDecimals);
      const prevAmount = roundMoney(prevCategoryTotals[categoryId] || 0, activeDecimals);
      const count = categoryCounts[categoryId] || 0;
      const budget = Number(cat?.monthly_budget) || 0;
      const currentSpent = roundMoney(currentMonthCatTotals[categoryId] || 0, activeDecimals);
      const topItems = [...(categoryTopTx[categoryId] || [])]
        .sort((a, b) => getPersonalExpenseAmount(b) - getPersonalExpenseAmount(a))
        .slice(0, 4);
      return {
        id: categoryId,
        name: cat?.name || 'Other',
        icon: cat?.icon || 'arrow-up-right',
        amount,
        prevAmount,
        deltaAmount: previousWindow ? roundMoney(amount - prevAmount, activeDecimals) : null,
        deltaPct: previousWindow && prevAmount > 0 ? Math.round(((amount - prevAmount) / prevAmount) * 100) : null,
        count,
        avgTicket: count > 0 ? roundMoney(amount / count, activeDecimals) : 0,
        pct: totalExpense > 0 ? Math.round((amount / totalExpense) * 100) : 0,
        exactShare: totalExpense > 0 ? amount / totalExpense : 0,
        budget: activeCurrency === baseHomeCurrency ? budget : 0,
        budgetPct: activeCurrency === baseHomeCurrency && budget > 0 ? Math.round((currentSpent / budget) * 100) : null,
        color: getCategoryAccentColor(cat, index),
        topItems
      };
    })
    .sort((a, b) => b.amount - a.amount);

  const isHomeCurrencyActive = activeCurrency === baseHomeCurrency;
  const budgetedCategories = isHomeCurrencyActive
    ? categories
        .filter((cat) => cat.type === 'expense' && Number(cat.monthly_budget) > 0)
        .map((cat, index) => {
          const spent = roundMoney(currentMonthCatTotals[cat.id] || 0, activeDecimals);
          const limit = Number(cat.monthly_budget);
          const remaining = Math.max(0, roundMoney(limit - spent, activeDecimals));
          const pct = Math.round((spent / limit) * 100);
          const paceStatus =
            pct > 100 ? 'over' : pct > monthElapsedPct + 15 ? 'fast' : pct >= 80 ? 'watch' : 'on_track';
          return {
            id: cat.id,
            name: cat.name,
            icon: cat.icon || 'arrow-up-right',
            spent,
            limit,
            remaining,
            overBy: Math.max(0, roundMoney(spent - limit, activeDecimals)),
            pct,
            safeDailyLimit: roundMoney(remaining / remainingDaysInMonth, activeDecimals),
            paceStatus,
            color: getCategoryAccentColor(cat, index)
          };
        })
        .sort((a, b) => b.pct - a.pct)
    : [];

  const totalBudgetLimit = roundMoney(budgetedCategories.reduce((sum, item) => sum + item.limit, 0), activeDecimals);
  const totalBudgetSpent = roundMoney(budgetedCategories.reduce((sum, item) => sum + item.spent, 0), activeDecimals);
  const currentMonthSafeDaily =
    totalBudgetLimit > 0 ? roundMoney(Math.max(0, totalBudgetLimit - totalBudgetSpent) / remainingDaysInMonth, activeDecimals) : null;

  const walletBreakdown = Object.keys(walletTotals)
    .map((accountId, index) => {
      const account = walletById.get(accountId);
      const amount = roundMoney(walletTotals[accountId], activeDecimals);
      return {
        id: accountId,
        name: account?.name || 'Account',
        icon: account?.icon || 'credit-card',
        color: account?.color || WALLET_COLORS[index % WALLET_COLORS.length],
        amount,
        pct: totalExpense > 0 ? Math.round((amount / totalExpense) * 100) : 0
      };
    })
    .sort((a, b) => b.amount - a.amount);

  const walletCashflow = Object.entries(walletFlows)
    .map(([accountId, flow], index) => {
      const account = walletById.get(accountId);
      const totalIn = roundMoney(flow.regularInflow + flow.settlementInflow + flow.transferIn, activeDecimals);
      const totalOut = roundMoney(flow.outflow + flow.transferOut, activeDecimals);
      return {
        id: accountId,
        name: account?.name || 'Account',
        icon: account?.icon || 'credit-card',
        color: account?.color || WALLET_COLORS[index % WALLET_COLORS.length],
        outflow: roundMoney(flow.outflow, activeDecimals),
        personalSpend: roundMoney(flow.personalSpend, activeDecimals),
        inflow: roundMoney(flow.regularInflow + flow.settlementInflow, activeDecimals),
        transferNet: roundMoney(flow.transferIn - flow.transferOut, activeDecimals),
        net: roundMoney(totalIn - totalOut, activeDecimals),
        expenseSharePct: totalExpense > 0 ? Math.round((flow.personalSpend / totalExpense) * 100) : 0
      };
    })
    .filter((w) => w.outflow > 0 || w.inflow > 0 || w.transferNet !== 0)
    .sort((a, b) => b.personalSpend - a.personalSpend || b.inflow - a.inflow);

  const incomeBreakdown = Object.keys(incomeCatTotals)
    .map((categoryId, index) => {
      const cat = categoryById.get(categoryId);
      const amount = roundMoney(incomeCatTotals[categoryId], activeDecimals);
      return {
        id: categoryId,
        name: cat?.name || 'Other Income',
        icon: cat?.icon || 'wallet',
        amount,
        count: incomeCatCounts[categoryId] || 0,
        pct: totalIncome > 0 ? Math.round((amount / totalIncome) * 100) : 0,
        color: getCategoryAccentColor(cat, index)
      };
    })
    .sort((a, b) => b.amount - a.amount);

  const topMerchants = Array.from(merchantMap.values())
    .sort((a, b) => b.amount - a.amount || b.count - a.count)
    .slice(0, 6)
    .map((m) => ({
      ...m,
      amount: roundMoney(m.amount, activeDecimals),
      avgTicket: roundMoney(m.amount / Math.max(1, m.count), activeDecimals),
      sharePct: totalExpense > 0 ? Math.round((m.amount / totalExpense) * 100) : 0
    }));

  const cashFlowSankey = buildCashFlowSankey(
    totalIncome,
    totalExpense,
    roundMoney(totalIncome - totalExpense, activeDecimals),
    incomeBreakdown,
    categoryBreakdown,
    activeDecimals
  );

  const categoryMovers = previousWindow
    ? {
        surges: categoryBreakdown
          .filter((c) => (c.deltaAmount || 0) > 0 && c.prevAmount > 0)
          .sort((a, b) => b.deltaAmount - a.deltaAmount)
          .slice(0, 3),
        drops: categoryBreakdown
          .filter((c) => (c.deltaAmount || 0) < 0 && c.prevAmount > 0)
          .sort((a, b) => a.deltaAmount - b.deltaAmount)
          .slice(0, 3)
      }
    : { surges: [], drops: [] };

  const smartInsights = [];
  if (longestNoSpendStreak >= 2) {
    smartInsights.push({
      icon: 'flame',
      title: `${longestNoSpendStreak}-Day Zero-Spend Streak`,
      detail:
        currentNoSpendStreak > 0
          ? `Active streak: ${currentNoSpendStreak} ${currentNoSpendStreak === 1 ? 'day' : 'days'} without spending.`
          : `Best streak in this period across ${noSpendDays} zero-spend days (${noSpendPct}%).`
    });
  } else if (noSpendDays > 0 && effectiveDays >= 3) {
    smartInsights.push({
      icon: 'shield-check',
      title: `${noSpendDays} Zero-Spend ${noSpendDays === 1 ? 'Day' : 'Days'}`,
      detail: `${noSpendPct}% of this ${effectiveDays}-day period recorded zero expenses.`
    });
  }
  if (weekendVsWeekday.weekendRatio && weekendVsWeekday.weekendRatio >= 1.35 && weekendCount >= 2) {
    smartInsights.push({
      icon: 'party-popper',
      title: `Weekend Surge (${weekendVsWeekday.weekendRatio}×)`,
      detail: `Weekend daily spend averages ${weekendVsWeekday.weekendRatio}× higher than Mon–Fri.`
    });
  }
  const fastBudget = budgetedCategories.find((b) => b.paceStatus === 'over' || b.paceStatus === 'fast');
  if (fastBudget) {
    smartInsights.push({
      icon: fastBudget.icon,
      title:
        fastBudget.paceStatus === 'over'
          ? `Over Limit: ${fastBudget.name}`
          : `Fast Burn: ${fastBudget.name}`,
      detail: `Used ${fastBudget.pct}% of monthly limit (${monthElapsedPct}% through the month).`
    });
  }
  if (categoryBreakdown[0] && totalExpense > 0) {
    const deltaNote =
      categoryBreakdown[0].deltaPct !== null
        ? ` (${categoryBreakdown[0].deltaPct > 0 ? '+' : ''}${categoryBreakdown[0].deltaPct}% vs prev)`
        : '';
    smartInsights.push({
      icon: categoryBreakdown[0].icon,
      title: `Top Category: ${categoryBreakdown[0].name}`,
      detail: `${categoryBreakdown[0].pct}% of expenditure in this period${deltaNote}.`
    });
  }
  if (paretoTop20PctShare >= 55 && expenseCount >= 5) {
    smartInsights.push({
      icon: 'scale',
      title: `Concentrated Spend (${paretoTop20PctShare}%)`,
      detail: `Your largest purchases drive ${paretoTop20PctShare}% of total spend.`
    });
  }
  if (peakTimeSlot && peakTimeSlot.amount > 0) {
    smartInsights.push({
      icon: peakTimeSlot.icon,
      title: `Peak Window: ${peakTimeSlot.label}`,
      detail: `${peakTimeSlot.pct}% of expenditure occurred during ${peakTimeSlot.sub}.`
    });
  }

  return {
    activeCurrency,
    availableCurrencies,
    homeCurrency: baseHomeCurrency,
    windowLabel: activeWindow.label,
    effectiveDays,
    dataSpanDays: hasFilteredSpan ? effectiveDays : 0,
    periodStartAt: hasFilteredSpan ? periodStartDate.getTime() : null,
    periodEndAt: hasFilteredSpan
      ? (analyticsRange === 'custom' && periodEndDate.getTime() > now.getTime() ? streakEndDate : periodEndDate).getTime()
      : null,
    daysInCurrentMonth,
    monthElapsedPct,
    remainingDaysInMonth,
    filteredTx,
    totalExpense,
    grossOutflow,
    totalIncome,
    totalSettledInPeriod,
    owedCreatedInPeriod,
    netFlow: roundMoney(totalIncome - totalExpense, activeDecimals),
    netFlowDelta,
    prevPeriodExpense,
    prevPeriodIncome,
    expenseDeltaPct,
    incomeDeltaPct,
    savingsRate,
    dailyAvgExpense,
    projectedMonthSpend,
    currentMonthTotalExpense,
    totalLiquidBalance,
    cashRunwayDays,
    currentMonthSafeDaily,
    avgTicket,
    medianTicket,
    p90Ticket,
    paretoTop20PctShare,
    activeSpendDays,
    noSpendDays,
    noSpendPct,
    longestNoSpendStreak,
    currentNoSpendStreak,
    peakSingleDay,
    expenseCount,
    totalTxCount: filteredTx.length,
    transferCount,
    transferVolume,
    shortcutCount,
    appCount,
    shortcutPct: filteredTx.length > 0 ? Math.round((shortcutCount / filteredTx.length) * 100) : 0,
    sourceBreakdown: {
      app: { count: appCount, amount: roundMoney(appExpenseAmount, activeDecimals) },
      shortcut: { count: shortcutCount, amount: roundMoney(shortcutExpenseAmount, activeDecimals) }
    },
    trendBars,
    maxTrendSpend,
    trendAvg,
    dualTrendBars,
    maxDualTrendVal,
    balanceTrajectory,
    cashFlowSankey,
    recurringSummary,
    categoryMovers,
    paceSeries,
    calendarHeatmap,
    dowBreakdown,
    peakDow,
    weekendVsWeekday,
    timeOfDayBreakdown,
    peakTimeSlot,
    ticketBuckets: {
      micro: { ...ticketBuckets.micro, amount: roundMoney(ticketBuckets.micro.amount, activeDecimals) },
      medium: { ...ticketBuckets.medium, amount: roundMoney(ticketBuckets.medium.amount, activeDecimals) },
      large: { ...ticketBuckets.large, amount: roundMoney(ticketBuckets.large.amount, activeDecimals) }
    },
    categoryBreakdown,
    incomeBreakdown,
    topMerchants,
    currentMonthCatTotals,
    homeMonthCatTotals,
    budgetedCategories,
    totalBudgetLimit,
    totalBudgetSpent,
    walletBreakdown,
    walletCashflow,
    topExpenses: [...expenseList]
      .sort((a, b) => getPersonalExpenseAmount(b) - getPersonalExpenseAmount(a))
      .slice(0, 5),
    smartInsights
  };
}
