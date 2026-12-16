import React, { useEffect, useMemo, useRef } from 'react';
import {
  useKeypadContext,
  useLedgerState,
  useUiState,
  useWorkspaceActions
} from '../hooks/useWorkspace';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  Calendar,
  Handshake,
  Receipt,
  RotateCw
} from 'lucide-react';
import { ACCOUNT_COLORS, getContrastInkColor } from '../constants';
import {
  convertCurrencyAmount,
  DEFAULT_RATES_USD,
  formatCurrencyAmount,
  getCurrencyMeta,
  getExchangeRate,
  normalizeCurrencyCode,
  roundForCurrency
} from '../currencies';
import {
  computePeriodPulseSummary,
  computeSplitShareFromPreset,
  formatDayGroupLabel,
  getCategoryAccentColor,
  getTransferReceiveAmount,
  isSettlementTx
} from '../analytics';
import { playQuickChip } from '../sounds';
import { AppIcon } from './AppIcon';
import { SegmentedControl, SelectionChip, SplitSharePicker } from './Controls';

const EMPTY_ARRAY = [];

const ENTRY_TYPE_OPTIONS = [
  {
    id: 'expense',
    ariaLabel: 'Expense',
    label: (
      <span className="inline-flex items-center gap-1">
        <ArrowUpRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Expense</span>
      </span>
    )
  },
  {
    id: 'income',
    ariaLabel: 'Income',
    label: (
      <span className="inline-flex items-center gap-1">
        <ArrowDownLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Income</span>
      </span>
    )
  },
  {
    id: 'transfer',
    ariaLabel: 'Transfer',
    label: (
      <span className="inline-flex items-center gap-1">
        <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Transfer</span>
      </span>
    )
  }
];

const QUICK_ADD_DEFAULT = [50, 100, 500, 1000];
const QUICK_ADD_WESTERN = [10, 25, 50, 100];
const QUICK_ADD_YEN = [500, 1000, 5000, 10000];
const QUICK_ADD_KILOS = [5000, 10000, 50000, 100000];
const NUMPAD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'DEL'];

function getQuickAddAmounts(currencyCode, fxRates = null) {
  const code = normalizeCurrencyCode(currencyCode, 'INR');
  const rate = Number(fxRates?.[code] || DEFAULT_RATES_USD[code] || 0);
  if (rate >= 500) return QUICK_ADD_KILOS;
  if (rate >= 95 || code === 'JPY') return QUICK_ADD_YEN;
  if ((rate > 0 && rate <= 3.5) || ['USD', 'EUR', 'GBP', 'SGD', 'CAD', 'AUD', 'CHF', 'NZD', 'KWD', 'BHD', 'OMR'].includes(code)) {
    return QUICK_ADD_WESTERN;
  }
  return QUICK_ADD_DEFAULT;
}

function formatDateChipLabel(dateStr, todayStr) {
  if (!dateStr || dateStr === todayStr) return 'Today';
  const [year, month, day] = dateStr.split('-').map(Number);
  if (!year || !month || !day) return 'Today';
  const target = new Date(year, month - 1, day);
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (target.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return target.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    ...(target.getFullYear() !== now.getFullYear() ? { year: '2-digit' } : {})
  });
}

export function KeypadTab(props = {}) {
  const wsKeypad = useKeypadContext();
  const wsLedger = useLedgerState();
  const wsUi = useUiState();
  const wsActions = useWorkspaceActions();

  const theme = props.theme ?? wsUi?.theme;
  const tabTransitionClass = props.tabTransitionClass ?? wsUi?.tabTransitionClass;
  const privacyMode = props.privacyMode ?? wsUi?.privacyMode;
  const entryType = props.entryType ?? wsKeypad?.entryType;
  const setEntryType = props.setEntryType ?? wsActions?.setEntryType;
  const entryDate = props.entryDate ?? wsKeypad?.entryDate;
  const setEntryDate = props.setEntryDate ?? wsActions?.setEntryDate;
  const todayDateStr = props.todayDateStr ?? wsKeypad?.todayDateStr;
  const setSelectedCategoryId = props.setSelectedCategoryId ?? wsActions?.setSelectedCategoryId;
  const amountStr = props.amountStr ?? wsKeypad?.amountStr;
  const formattedDisplayAmount = props.formattedDisplayAmount ?? wsKeypad?.formattedDisplayAmount;
  const amountFontSizeClass = props.amountFontSizeClass ?? wsKeypad?.amountFontSizeClass;
  const isAmountAnimating = props.isAmountAnimating ?? wsKeypad?.isAmountAnimating;
  const homeCurrency = props.homeCurrency ?? wsLedger?.homeCurrency ?? 'INR';
  const fxRates = props.fxRates ?? wsLedger?.fxRates ?? null;
  const transferReceiveAmount = props.transferReceiveAmount ?? wsKeypad?.transferReceiveAmount ?? '';
  const setTransferReceiveAmount = props.setTransferReceiveAmount ?? wsActions?.setTransferReceiveAmount ?? null;
  const currencySymbol = props.currencySymbol ?? wsLedger?.currencySymbol;
  const note = props.note ?? wsKeypad?.note;
  const setNote = props.setNote ?? wsActions?.setNote;
  const noteInputRef = props.noteInputRef ?? wsKeypad?.noteInputRef;
  const recurringPresets = props.recurringPresets ?? wsKeypad?.recurringPresets;
  const onApplyPreset = props.onApplyPreset ?? wsActions?.handleApplyPreset;
  const selectedAccount = props.selectedAccount ?? wsKeypad?.selectedAccount;
  const accounts = props.accounts ?? wsLedger?.accounts ?? EMPTY_ARRAY;
  const selectedAccountId = props.selectedAccountId ?? wsKeypad?.selectedAccountId;
  const setSelectedAccountId = props.setSelectedAccountId ?? wsActions?.setSelectedAccountId;
  const destinationAccountId = props.destinationAccountId ?? wsKeypad?.destinationAccountId;
  const setDestinationAccountId = props.setDestinationAccountId ?? wsActions?.setDestinationAccountId;
  const filteredCategories = props.filteredCategories ?? wsKeypad?.filteredCategories;
  const selectedCategoryId = props.selectedCategoryId ?? wsKeypad?.selectedCategoryId;
  const onDigitPress = props.onDigitPress ?? wsActions?.handleDigitPress;
  const onQuickAddAmount = props.onQuickAddAmount ?? wsActions?.handleQuickAddAmount;
  const onSwapTransferAccounts = props.onSwapTransferAccounts ?? wsActions?.handleSwapTransferAccounts;
  const onSubmitTransaction = props.onSubmitTransaction ?? wsActions?.submitTransaction;
  const onOpenNewAccount = props.onOpenNewAccount ?? wsActions?.openNewAccountModal;
  const onOpenNewCategory = props.onOpenNewCategory ?? wsActions?.openNewCategoryModal;
  const splitConfig = props.splitConfig ?? wsKeypad?.splitConfig;
  const setSplitConfig = props.setSplitConfig ?? wsActions?.setSplitConfig;
  const recentTransactions = props.recentTransactions ?? wsLedger?.recentTransactions ?? [];
  const resolveTxCategory = props.resolveTxCategory ?? wsActions?.resolveTxCategory;
  const onOpenEditTransaction = props.onOpenEditTransaction ?? wsActions?.openEditTransactionModal;
  const hasOpenModal = props.hasOpenModal ?? wsUi?.hasOpenModal ?? false;
  const splitSummary = props.splitSummary ?? wsLedger?.splitSummary ?? null;
  const ledgerTransactions = wsLedger?.transactions;
  const analyticsRange = wsLedger?.analyticsRange ?? 'week';
  const customStartDate = wsLedger?.customStartDate ?? '';
  const customEndDate = wsLedger?.customEndDate ?? '';
  const analyticsCurrency = wsLedger?.analyticsCurrency ?? null;
  const hasPropAnalyticsData = Boolean(props.analyticsData);
  const computedPulse = useMemo(() => {
    if (hasPropAnalyticsData || !ledgerTransactions) return null;
    return computePeriodPulseSummary({
      transactions: ledgerTransactions,
      wallets: accounts,
      analyticsRange,
      customStartDate,
      customEndDate,
      currencyFilter: analyticsCurrency,
      homeCurrency
    });
  }, [
    hasPropAnalyticsData,
    ledgerTransactions,
    accounts,
    analyticsRange,
    customStartDate,
    customEndDate,
    analyticsCurrency,
    homeCurrency
  ]);
  const analyticsData = props.analyticsData ?? computedPulse;
  const onSelectTab = props.onSelectTab ?? wsActions?.selectTab ?? null;

  const clearHoldTimerRef = useRef(null);
  const didLongClearRef = useRef(false);
  const digitPressRef = useRef(onDigitPress);
  const submitRef = useRef(onSubmitTransaction);

  useEffect(() => {
    digitPressRef.current = onDigitPress;
    submitRef.current = onSubmitTransaction;
  }, [onDigitPress, onSubmitTransaction]);
  const accountById = useMemo(() => new Map(accounts.map((item) => [item.id, item])), [accounts]);

  const cancelClearHold = () => clearTimeout(clearHoldTimerRef.current);

  useEffect(() => () => clearTimeout(clearHoldTimerRef.current), []);

  useEffect(() => {
    const handlePhysicalKeyDown = (event) => {
      if (hasOpenModal || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      const tagName = target?.tagName;
      if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT' || target?.isContentEditable) {
        return;
      }

      if (/^[0-9]$/.test(event.key) || event.key === '.') {
        event.preventDefault();
        digitPressRef.current(event.key);
        return;
      }
      if (event.key === 'Backspace') {
        event.preventDefault();
        digitPressRef.current('DEL');
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        digitPressRef.current('CLEAR');
        return;
      }
      if (event.key === 'Enter') {
        if (tagName === 'A' || (tagName === 'BUTTON' && !target.hasAttribute('data-keypad-key'))) {
          return;
        }
        event.preventDefault();
        submitRef.current();
      }
    };

    window.addEventListener('keydown', handlePhysicalKeyDown);
    return () => window.removeEventListener('keydown', handlePhysicalKeyDown);
  }, [hasOpenModal]);

  const baseHome = normalizeCurrencyCode(homeCurrency || currencySymbol, 'INR');
  const activeCurrency = normalizeCurrencyCode(selectedAccount?.currency || baseHome, baseHome);
  const activeCurrencyMeta = getCurrencyMeta(activeCurrency);
  const activeSymbol = activeCurrencyMeta.symbol;
  const symbolNeedsSpace = /[A-Za-z0-9\u0600-\u06FF]$/.test(activeSymbol);
  const quickAddAmounts = getQuickAddAmounts(activeCurrency, fxRates);
  const hasMultipleCurrencies = useMemo(
    () => new Set(accounts.map((a) => normalizeCurrencyCode(a?.currency || baseHome, baseHome))).size > 1,
    [accounts, baseHome]
  );

  const numericAmount = parseFloat(amountStr) || 0;
  const currentBalance = Number(selectedAccount?.balance || 0);
  const projectedBalance = roundForCurrency(
    entryType === 'income' ? currentBalance + numericAmount : currentBalance - numericAmount,
    activeCurrency
  );
  const willOverdraw = Boolean(
    selectedAccount && numericAmount > 0 && entryType !== 'income' && projectedBalance < 0
  );

  const destinationAccount =
    entryType === 'transfer' ? accounts.find((a) => a.id === destinationAccountId) || null : null;
  const destCurrency = destinationAccount
    ? normalizeCurrencyCode(destinationAccount.currency || baseHome, activeCurrency)
    : activeCurrency;
  const destCurrencyMeta = getCurrencyMeta(destCurrency);
  const destSymbolNeedsSpace = /[A-Za-z0-9\u0600-\u06FF]$/.test(destCurrencyMeta.symbol);
  const isCrossCurrencyTransfer =
    entryType === 'transfer' && Boolean(destinationAccount) && activeCurrency !== destCurrency;
  const effectiveRates = fxRates || DEFAULT_RATES_USD;
  const liveFxRate = isCrossCurrencyTransfer
    ? getExchangeRate(activeCurrency, destCurrency, effectiveRates)
    : 1;
  const formattedFxRate =
    liveFxRate >= 100
      ? liveFxRate.toFixed(2)
      : liveFxRate >= 1
      ? liveFxRate.toFixed(4).replace(/\.?0+$/, '')
      : liveFxRate.toFixed(6).replace(/\.?0+$/, '');
  const convertedEstimate =
    isCrossCurrencyTransfer && numericAmount > 0
      ? convertCurrencyAmount(numericAmount, activeCurrency, destCurrency, effectiveRates)
      : numericAmount;
  const parsedManualReceive = parseFloat(transferReceiveAmount);
  const effectiveReceiveAmount = isCrossCurrencyTransfer
    ? Number.isFinite(parsedManualReceive) && parsedManualReceive > 0
      ? parsedManualReceive
      : convertedEstimate
    : numericAmount;
  const projectedDestinationBalance = roundForCurrency(
    Number(destinationAccount?.balance || 0) + effectiveReceiveAmount,
    destCurrency
  );

  const [integerDisplay, decimalDisplay] = String(formattedDisplayAmount).split('.');
  const isCustomDate = Boolean(entryDate && entryDate !== todayDateStr);
  const dateChipLabel = formatDateChipLabel(entryDate, todayDateStr);
  const isSplitActive = entryType === 'expense' && Boolean(splitConfig?.enabled);
  const splitPreview = isSplitActive
    ? computeSplitShareFromPreset(numericAmount, splitConfig, activeCurrency)
    : { isSplit: false, myShare: numericAmount, owed: 0, invalid: false };
  const splitBadgeLabel =
    splitConfig?.mode === 'owed'
      ? 'Owed'
      : splitConfig?.mode === 'custom'
      ? 'Custom'
      : `1/${Math.max(2, Math.floor(Number(splitConfig?.divisor) || 2))}`;
  const splitBadgeText = splitConfig?.splitWith?.trim()
    ? `${splitConfig.splitWith.trim()} · ${splitBadgeLabel}`
    : splitBadgeLabel;

  const desktopAmountScaleClass =
    amountFontSizeClass === 'text-[22px]'
      ? 'md:text-[28px]'
      : amountFontSizeClass === 'text-[26px]'
      ? 'md:text-[32px]'
      : amountFontSizeClass === 'text-[30px]'
      ? 'md:text-[36px]'
      : amountFontSizeClass === 'text-[34px]'
      ? 'md:text-[42px]'
      : 'md:text-[50px]';

  const primaryBtnClass =
    entryType === 'income'
      ? theme.primaryBtnIncome
      : entryType === 'transfer'
      ? theme.primaryBtnTransfer
      : theme.primaryBtnExpense;

  const heroSurfaceClass = willOverdraw
    ? theme.heroCardWarning
    : entryType === 'income'
    ? theme.heroCardIncome
    : entryType === 'transfer'
    ? theme.heroCardTransfer
    : theme.heroCardExpense;

  const heroAmbientGradient = willOverdraw
    ? `radial-gradient(ellipse 85% 65% at 50% 0%, rgba(${theme.expenseRgb}, ${theme.isDark ? 0.28 : 0.18}) 0%, rgba(${theme.expenseRgb}, 0) 70%)`
    : entryType === 'income'
    ? `radial-gradient(ellipse 85% 65% at 50% 0%, rgba(${theme.incomeRgb}, ${theme.isDark ? 0.24 : 0.16}) 0%, rgba(${theme.incomeRgb}, 0) 70%)`
    : entryType === 'transfer'
    ? `radial-gradient(ellipse 85% 65% at 50% 0%, rgba(${theme.transferRgb}, ${theme.isDark ? 0.24 : 0.16}) 0%, rgba(${theme.transferRgb}, 0) 70%)`
    : `radial-gradient(ellipse 85% 65% at 50% 0%, rgba(${theme.expenseRgb}, ${theme.isDark ? 0.24 : 0.16}) 0%, rgba(${theme.expenseRgb}, 0) 70%)`;

  const renderRecentEntriesCard = (visibilityClass, maxItems = 6) =>
    recentTransactions.length > 0 ? (
      <div className={`${visibilityClass} flex-col p-3.5 rounded-3xl space-y-2.5 overflow-hidden ${theme.card}`}>
        <div className="flex items-center justify-between px-0.5 shrink-0">
          <span className={`text-[11px] font-display uppercase tracking-wider font-bold ${theme.textMuted}`}>
            Recent Entries
          </span>
          {onSelectTab ? (
            <button
              type="button"
              onClick={() => {
                playQuickChip();
                onSelectTab('wallets');
              }}
              className={`inline-flex items-center gap-1 text-[10.5px] font-display font-bold tactile-press ${theme.textAccent}`}
            >
              <span>View all</span>
              <ArrowRight className="w-3 h-3 shrink-0" aria-hidden="true" />
            </button>
          ) : (
            <span className={`text-[10.5px] font-semibold ${theme.textMuted}`}>Click to edit</span>
          )}
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto custom-scroll space-y-1.5 pr-0.5">
          {recentTransactions.slice(0, maxItems).map((tx, index) => {
            const sourceAccount = accountById.get(tx.wallet_id);
            const destAccount = accountById.get(tx.to_wallet_id);
            const txCurrency = normalizeCurrencyCode(tx.currency || sourceAccount?.currency || baseHome, baseHome);
            const txMeta = getCurrencyMeta(txCurrency);
            const txDestCurr = normalizeCurrencyCode(destAccount?.currency || txCurrency, txCurrency);
            const isCrossTransfer = tx.type === 'transfer' && Boolean(destAccount) && txCurrency !== txDestCurr;
            const txReceive = isCrossTransfer ? getTransferReceiveAmount(tx) : Number(tx.amount || 0);
            const resolved = resolveTxCategory ? resolveTxCategory(tx) : { category: null, cleanNote: tx.note || '' };
            const isSettlement = isSettlementTx(tx);
            const badgeColor =
              tx.type === 'transfer'
                ? theme.transferHex
                : isSettlement
                ? theme.infoHex
                : tx.type === 'income'
                ? theme.incomeHex
                : getCategoryAccentColor(resolved.category, index);

            return (
              <button
                key={tx.id}
                type="button"
                onClick={() => onOpenEditTransaction?.(tx)}
                className={`w-full p-2 rounded-2xl flex items-center justify-between gap-2 text-left cursor-pointer tactile-press ${theme.listRow}`}
              >
                <div className="flex items-center gap-2.5 flex-1 min-w-0">
                  <span
                    className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${theme.iconBadge}`}
                    style={{ backgroundColor: badgeColor, color: getContrastInkColor(badgeColor, theme.isDark) }}
                  >
                    <AppIcon
                      icon={
                        tx.type === 'transfer'
                          ? 'arrow-left-right'
                          : isSettlement
                          ? 'handshake'
                          : resolved.category?.icon || (tx.type === 'income' ? 'arrow-down-left' : 'arrow-up-right')
                      }
                      fallback={tx.type === 'income' ? 'arrow-down-left' : 'arrow-up-right'}
                      className="w-4 h-4"
                    />
                  </span>
                  <div className="min-w-0">
                    <p className={`text-xs font-display font-bold truncate ${theme.textPrimary}`}>
                      {tx.type === 'transfer'
                        ? `${sourceAccount?.name || 'Account'} → ${destAccount?.name || 'Account'}`
                        : resolved.cleanNote ||
                          (isSettlement ? 'Split Payback' : resolved.category?.name) ||
                          (tx.type === 'income' ? 'Income' : 'Expense')}
                    </p>
                    <p className={`text-[10.5px] font-medium truncate ${theme.textMuted}`}>
                      {tx.type === 'transfer' ? resolved.cleanNote || 'Transfer' : sourceAccount?.name || 'Account'}
                      {tx.created_at ? ` · ${formatDayGroupLabel(tx.created_at)}` : ''}
                    </p>
                  </div>
                </div>
                <span
                  className={`text-xs font-display font-bold tabular-nums shrink-0 ${
                    tx.type === 'income'
                      ? theme.incomeText
                      : tx.type === 'transfer'
                      ? theme.transferText
                      : theme.textPrimary
                  }`}
                >
                  {privacyMode
                    ? `${txMeta.symbol}•••`
                    : isCrossTransfer
                    ? `-${formatCurrencyAmount(tx.amount || 0, txCurrency, { signed: false })} → +${formatCurrencyAmount(txReceive, txDestCurr, { signed: false })}`
                    : `${tx.type === 'income' ? '+' : tx.type === 'expense' ? '-' : ''}${formatCurrencyAmount(
                        tx.amount || 0,
                        txCurrency,
                        { signed: false }
                      )}`}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    ) : (
      <div className={`${visibilityClass} flex-col items-center justify-center text-center p-4 rounded-3xl ${theme.card}`}>
        <Receipt className={`w-5 h-5 mb-1.5 opacity-80 ${theme.textMuted}`} aria-hidden="true" />
        <p className={`text-xs font-display font-bold ${theme.textPrimary}`}>No recent entries</p>
        <p className={`text-[11px] font-medium mt-0.5 ${theme.textMuted}`}>
          Transactions you log appear here for quick editing.
        </p>
      </div>
    );

  return (
    <div
      className={`flex-1 min-h-0 -mx-4 px-4 pt-1 -mt-1 flex flex-col gap-2 overflow-y-auto overflow-x-hidden overscroll-y-contain overscroll-x-none touch-pan-y no-scrollbar md:grid md:grid-cols-12 md:gap-5 md:items-start lg:gap-6 lg:items-stretch lg:overflow-hidden lg:pb-6 ${tabTransitionClass}`}
    >
      <div className="contents md:flex md:flex-col md:gap-3 md:col-span-7 xl:col-span-5 md:min-w-0 lg:min-h-0 lg:overflow-y-auto lg:custom-scroll lg:-ml-3 lg:pl-3 lg:-mr-2 lg:pr-2 lg:pt-1 lg:-mt-1 lg:pb-3">
        <SegmentedControl
          theme={theme}
          ariaLabel="Transaction type"
          options={ENTRY_TYPE_OPTIONS}
          value={entryType}
          onChange={setEntryType}
          className="shrink-0 w-full"
        />

        {/* Primary Amount Display & Context Controls */}
        <div
          className={`w-full max-w-full py-2.5 px-4 md:py-4 md:px-5 rounded-[26px] flex flex-col items-center justify-center relative shrink-0 overflow-hidden transition-colors duration-200 ${heroSurfaceClass}`}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 transition-opacity duration-300"
            style={{ background: heroAmbientGradient }}
          />

          <div className="relative z-10 w-full flex items-center justify-between gap-2 mb-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <label
                className={`relative shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-display font-bold cursor-pointer tactile-press ${
                  isCustomDate ? `${theme.transferBadge} border ${theme.badgeBorder}` : theme.pillIdle
                }`}
              >
                <Calendar className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{dateChipLabel}</span>
                <input
                  type="date"
                  aria-label="Transaction date"
                  max={todayDateStr}
                  value={entryDate}
                  onChange={(e) => {
                    playQuickChip();
                    const picked = e.target.value;
                    setEntryDate(!picked || picked > todayDateStr ? todayDateStr : picked);
                  }}
                  className="absolute inset-0 opacity-0 w-full h-full cursor-pointer"
                />
              </label>

              {entryType === 'expense' && (
                <button
                  type="button"
                  aria-pressed={isSplitActive}
                  onClick={() => {
                    playQuickChip();
                    setSplitConfig((prev) => ({ ...prev, enabled: !prev.enabled }));
                  }}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-display font-bold min-w-0 max-w-[148px] tactile-press ${
                    isSplitActive ? `${theme.transferBadge} border ${theme.badgeBorder}` : theme.pillIdle
                  }`}
                >
                  <Handshake className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{isSplitActive ? splitBadgeText : 'Split'}</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isCustomDate && (
                <button
                  type="button"
                  onClick={() => {
                    playQuickChip();
                    setEntryDate(todayDateStr);
                  }}
                  aria-label="Reset date to today"
                  className={`px-2 py-0.5 rounded-full text-[10.5px] font-display font-bold tactile-press ${theme.pillIdle}`}
                >
                  Today
                </button>
              )}
              {amountStr !== '0' && (
                <button
                  type="button"
                  onClick={() => onDigitPress('CLEAR')}
                  aria-label="Reset amount"
                  className={`px-2.5 py-1 rounded-full text-[11px] font-display font-bold tactile-press ${theme.pillIdle}`}
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          <div
            className={`relative z-10 max-w-full flex items-baseline justify-center whitespace-nowrap ${amountFontSizeClass} ${desktopAmountScaleClass} leading-none font-display font-bold tracking-tight tabular-nums transition-transform duration-100 my-0.5 md:my-1.5 ${
              isAmountAnimating ? 'scale-[1.06] -rotate-1' : 'scale-100'
            } ${
              willOverdraw
                ? theme.expenseText
                : entryType === 'income'
                ? theme.incomeText
                : entryType === 'transfer'
                ? theme.transferText
                : theme.expenseText
            }`}
          >
            <span className={`${amountFontSizeClass === 'text-[22px]' || amountFontSizeClass === 'text-[26px]' ? 'text-xl' : 'text-2xl'} shrink-0 ${symbolNeedsSpace ? 'mr-1.5' : 'mr-1'} font-display ${theme.textMuted}`}>
              {entryType === 'income' ? '+' : entryType === 'expense' && amountStr !== '0' ? '-' : ''}
              {activeSymbol}
            </span>
            <span className={amountStr === '0' ? 'opacity-45' : ''}>{integerDisplay}</span>
            {decimalDisplay !== undefined && <span className="text-[0.68em] opacity-85">.{decimalDisplay}</span>}
          </div>

          <div className={`relative z-10 mt-1.5 w-full max-w-[280px] md:max-w-md xl:max-w-full rounded-full px-4 py-1.5 transition-colors ${theme.notePill}`}>
            <input
              ref={noteInputRef}
              type="text"
              enterKeyHint="done"
              aria-label="Transaction note"
              placeholder={entryType === 'transfer' ? 'Transfer note (e.g. ATM)...' : 'Add a note...'}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className={`w-full bg-transparent text-center text-[16px] leading-snug font-medium focus:outline-none ${theme.textSecondary}`}
            />
          </div>

          {amountStr === '0' && recurringPresets.length > 0 ? (
            <div className={`relative z-10 flex items-center gap-1.5 ${isSplitActive ? 'mt-1.5 md:mt-2' : 'mt-2'} overflow-x-auto touch-pan-x no-scrollbar justify-start sm:justify-center md:flex-wrap md:overflow-visible -mx-2.5 px-2.5 pb-2.5 md:mx-0 md:px-0 md:pb-1`}>
              {recurringPresets.map((preset) => {
                const presetCurrency = normalizeCurrencyCode(
                  preset.currency || accountById.get(preset.walletId)?.currency || activeCurrency,
                  activeCurrency
                );
                return (
                  <button
                    key={preset.key}
                    type="button"
                    title={`Apply ${preset.label}`}
                    onClick={() => onApplyPreset(preset)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-display font-bold flex items-center gap-1 shrink-0 tactile-press ${theme.chipSoft}`}
                  >
                    <RotateCw className={`w-3 h-3 opacity-70 shrink-0 ${theme.textMuted}`} aria-hidden="true" />
                    <AppIcon icon={preset.icon} className="w-3.5 h-3.5" />
                    <span className="max-w-[74px] truncate">{preset.label}</span>
                    <span className={`tabular-nums ${theme.textMuted}`}>
                      {formatCurrencyAmount(preset.amount, presetCurrency)}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className={`relative z-10 max-w-full flex items-center gap-1.5 overflow-x-auto touch-pan-x no-scrollbar -mx-2.5 px-2.5 ${isSplitActive ? 'mt-1.5 md:mt-2' : 'mt-2'} pb-2.5`}>
              {quickAddAmounts.map((increment) => (
                <button
                  key={increment}
                  type="button"
                  onClick={() => onQuickAddAmount(increment)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-display font-bold tabular-nums shrink-0 tactile-press ${theme.pillIdle}`}
                >
                  +{activeSymbol}{symbolNeedsSpace ? ' ' : ''}{increment >= 1000 ? `${increment / 1000}k` : increment}
                </button>
              ))}
            </div>
          )}

          {isSplitActive && (
            <div className={`relative z-10 w-full mt-1.5 pt-1.5 md:mt-2 md:pt-2 border-t border-dashed ${theme.divider}`}>
              <SplitSharePicker
                theme={theme}
                totalAmount={numericAmount}
                currencySymbol={activeSymbol}
                currencyCode={activeCurrency}
                splitState={splitConfig}
                onChange={setSplitConfig}
                compact
                decimals={activeCurrencyMeta.decimals}
                splitPeople={splitSummary?.knownSplitPeople || []}
              />
            </div>
          )}

          {selectedAccount && (
            <div
              className={`relative z-10 ${isSplitActive ? 'mt-1.5 pt-1.5 md:mt-2' : 'mt-2 pt-1.5'} border-t border-dashed w-full flex items-center justify-center flex-wrap gap-1.5 text-[11px] font-semibold ${theme.divider} ${theme.textMuted}`}
            >
            <span
              className={`w-2 h-2 rounded-full border shrink-0 ${theme.badgeBorder}`}
              style={{ backgroundColor: selectedAccount.color || theme.accentHex }}
              aria-hidden="true"
            />
            <span className={`inline-flex items-center gap-1 font-bold ${theme.textSecondary}`}>
              <AppIcon icon={selectedAccount.icon} fallback="credit-card" className="w-3.5 h-3.5" />
              <span>{selectedAccount.name}</span>
            </span>
            <span>·</span>
            <span className="tabular-nums">
              {privacyMode ? `${activeSymbol}••••` : formatCurrencyAmount(currentBalance, activeCurrency)}
            </span>
            {numericAmount > 0 && !privacyMode && (
              <>
                <ArrowRight className="w-3 h-3 shrink-0 opacity-75" aria-hidden="true" />
                <span
                  className={`font-display font-bold tabular-nums ${
                    willOverdraw ? theme.expenseText : entryType === 'income' ? theme.incomeText : theme.textSecondary
                  }`}
                >
                  {formatCurrencyAmount(projectedBalance, activeCurrency)}
                </span>
                {willOverdraw && (
                  <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-display font-bold ${theme.expenseSoft}`}>
                    Negative
                  </span>
                )}
                {isSplitActive && !splitPreview.invalid && (
                  <>
                    <span className="opacity-45">·</span>
                    <span className={theme.textSecondary}>
                      Mine {formatCurrencyAmount(splitPreview.myShare, activeCurrency)}
                    </span>
                    <span className={`font-display font-bold tabular-nums ${theme.transferText}`}>
                      Owed {formatCurrencyAmount(splitPreview.owed, activeCurrency)}
                    </span>
                  </>
                )}
                {entryType === 'transfer' && destinationAccount && (
                  <>
                    <span className="opacity-45">|</span>
                    <span className={`inline-flex items-center gap-1 font-bold ${theme.textSecondary}`}>
                      <AppIcon icon={destinationAccount.icon} fallback="credit-card" className="w-3.5 h-3.5" />
                      <span>{destinationAccount.name}</span>
                    </span>
                    <span className={`inline-flex items-center gap-1 font-display font-bold tabular-nums ${projectedDestinationBalance < 0 ? theme.expenseText : theme.incomeText}`}>
                      <ArrowRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span>{formatCurrencyAmount(projectedDestinationBalance, destCurrency)}</span>
                    </span>
                  </>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Account & Category Selectors */}
      <div className="w-full min-w-0 space-y-1.5 shrink-0">
        <div className="w-full min-w-0 space-y-1">
          <div className="flex items-center justify-between px-0.5">
            <span className={`text-[11px] font-display uppercase tracking-wider font-bold ${theme.textMuted}`}>
              {entryType === 'transfer' ? 'From Account → To Account' : 'Select Account'}
            </span>
            {entryType === 'transfer' && accounts.length > 1 && (
              <button
                type="button"
                onClick={onSwapTransferAccounts}
                className={`inline-flex items-center gap-1 text-[11px] font-display font-bold tactile-press ${theme.transferText}`}
              >
                <ArrowLeftRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span>Swap</span>
              </button>
            )}
          </div>

          <div className="flex gap-2 overflow-x-auto touch-pan-x overscroll-x-contain no-scrollbar -mx-3 px-3 -mt-2 pt-2 -mb-3 pb-4 md:flex-wrap md:overflow-visible md:mx-0 md:px-0 md:mt-0 md:pt-0.5 md:mb-0 md:pb-1.5">
            {accounts.length === 0 ? (
              <SelectionChip theme={theme} active={false} onClick={onOpenNewAccount}>
                + Add your first account
              </SelectionChip>
            ) : (
              accounts.map((account, index) => {
                const active = selectedAccountId === account.id;
                const acctCurr = normalizeCurrencyCode(account.currency || baseHome, baseHome);
                const acctSym = getCurrencyMeta(acctCurr).symbol;
                return (
                  <SelectionChip
                    key={account.id}
                    theme={theme}
                    active={active}
                    accentColor={account.color || ACCOUNT_COLORS[index % ACCOUNT_COLORS.length]}
                    onClick={() => {
                      playQuickChip();
                      setSelectedAccountId(account.id);
                    }}
                  >
                    <AppIcon icon={account.icon} fallback="credit-card" className="w-3.5 h-3.5" />
                    <span>{account.name}</span>
                    <span className={`text-[11px] tabular-nums ${active ? 'opacity-90 font-extrabold' : 'opacity-75'}`}>
                      {privacyMode
                        ? `${acctSym}•••`
                        : formatCurrencyAmount(account.balance || 0, acctCurr)}
                    </span>
                  </SelectionChip>
                );
              })
            )}
          </div>

          {entryType === 'transfer' && accounts.length > 1 && (
            <div className="space-y-1.5">
              <div className="flex gap-2 overflow-x-auto touch-pan-x overscroll-x-contain no-scrollbar -mx-3 px-3 -mt-2 pt-2 -mb-3 pb-4 md:flex-wrap md:overflow-visible md:mx-0 md:px-0 md:mt-0 md:pt-0.5 md:mb-0 md:pb-1.5">
                {accounts
                  .filter((account) => account.id !== selectedAccountId)
                  .map((account, index) => {
                    const active = destinationAccountId === account.id;
                    const acctCurr = normalizeCurrencyCode(account.currency || baseHome, baseHome);
                    const acctSym = getCurrencyMeta(acctCurr).symbol;
                    return (
                      <SelectionChip
                        key={account.id}
                        theme={theme}
                        active={active}
                        accentColor={account.color || ACCOUNT_COLORS[index % ACCOUNT_COLORS.length]}
                        onClick={() => {
                          playQuickChip();
                          setDestinationAccountId(account.id);
                        }}
                      >
                        <ArrowRight className="w-3 h-3 shrink-0 opacity-75" aria-hidden="true" />
                        <AppIcon icon={account.icon} fallback="credit-card" className="w-3.5 h-3.5" />
                        <span>{account.name}</span>
                        <span className={`text-[11px] tabular-nums ${active ? 'opacity-90 font-extrabold' : 'opacity-75'}`}>
                          {privacyMode
                            ? `${acctSym}•••`
                            : formatCurrencyAmount(account.balance || 0, acctCurr)}
                        </span>
                      </SelectionChip>
                    );
                  })}
              </div>

              {isCrossCurrencyTransfer && setTransferReceiveAmount && (
                <div className={`px-3 py-2 rounded-2xl flex items-center justify-between gap-2 ${theme.cardSubtle}`}>
                  <div className="min-w-0">
                    <p className={`text-[10.5px] font-display font-bold uppercase truncate ${theme.textMuted}`}>
                      Receive in {destinationAccount.name} ({destCurrencyMeta.code})
                    </p>
                    <p className={`text-[10.5px] font-medium truncate ${theme.textMuted}`}>
                      {hasMultipleCurrencies ? `1 ${activeCurrencyMeta.code} ≈ ${destCurrencyMeta.symbol}${destSymbolNeedsSpace ? ' ' : ''}${formattedFxRate}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {transferReceiveAmount !== '' && (
                      <button
                        type="button"
                        onClick={() => {
                          playQuickChip();
                          setTransferReceiveAmount('');
                        }}
                        title="Reset to live FX rate"
                        className={`px-2 py-1 rounded-full text-[10px] font-display font-bold tactile-press ${theme.pillIdle}`}
                      >
                        Auto
                      </button>
                    )}
                    <div className={`flex items-center gap-1 rounded-xl px-2.5 py-1 shrink-0 ${theme.input}`}>
                      <span className={`text-xs font-display font-bold ${theme.textMuted}`}>{destCurrencyMeta.symbol}</span>
                      <input
                        type="number"
                        step={destCurrencyMeta.decimals === 0 ? '1' : destCurrencyMeta.decimals === 3 ? '0.001' : '0.01'}
                        min="0"
                        aria-label={`Receive amount in ${destCurrencyMeta.code}`}
                        placeholder={numericAmount > 0 ? String(convertedEstimate) : '0'}
                        value={transferReceiveAmount}
                        onChange={(e) => setTransferReceiveAmount(e.target.value)}
                        className="w-[74px] sm:w-[88px] bg-transparent text-[16px] md:text-xs font-display font-bold tabular-nums text-right focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {entryType !== 'transfer' && (
          <div className="space-y-1">
            <div className="flex items-center justify-between px-0.5">
              <span className={`text-[11px] font-display uppercase tracking-wider font-bold ${theme.textMuted}`}>
                {entryType === 'income' ? 'Income Category' : 'Expense Category'}
              </span>
              <button
                type="button"
                onClick={() => onOpenNewCategory(entryType === 'income' ? 'income' : 'expense')}
                className={`text-[11px] font-display font-bold ${theme.textSecondary} tactile-press`}
              >
                + Custom
              </button>
            </div>
            <div className="flex gap-2 overflow-x-auto touch-pan-x overscroll-x-contain no-scrollbar -mx-3 px-3 -mt-2 pt-2 -mb-3 pb-4 md:flex-wrap md:overflow-visible md:mx-0 md:px-0 md:mt-0 md:pt-0.5 md:mb-0 md:pb-1.5">
              {filteredCategories.length === 0 ? (
                <SelectionChip
                  theme={theme}
                  active={false}
                  onClick={() => onOpenNewCategory(entryType === 'income' ? 'income' : 'expense')}
                >
                  + Add {entryType} category
                </SelectionChip>
              ) : (
                filteredCategories.map((category, index) => (
                  <SelectionChip
                    key={category.id}
                    theme={theme}
                    active={selectedCategoryId === category.id}
                    accentColor={getCategoryAccentColor(category, index)}
                    onClick={() => {
                      playQuickChip();
                      setSelectedCategoryId(category.id);
                    }}
                  >
                    <AppIcon icon={category.icon} fallback="circle-dollar-sign" className="w-3.5 h-3.5" />
                    <span>{category.name}</span>
                  </SelectionChip>
                ))
              )}
            </div>
          </div>
        )}
        </div>
      </div>

      {/* Numeric Keypad & Desktop Activity Rail */}
      <div className="w-full min-w-0 flex-1 min-h-[208px] flex flex-col justify-end gap-1.5 sm:gap-2 md:flex-none md:col-span-5 md:min-h-0 md:min-w-0 md:justify-start md:gap-3 lg:h-full xl:col-span-4">
        <div className="flex-1 min-h-[156px] max-h-[280px] md:flex-none md:min-h-0 md:max-h-none lg:h-[264px] xl:h-[304px] grid grid-cols-3 grid-rows-4 gap-1.5 sm:gap-2 md:gap-2.5">
          {NUMPAD_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              data-keypad-key={key}
              aria-label={key === 'DEL' ? 'Delete last digit' : key === '.' ? 'Decimal point' : `Digit ${key}`}
              onClick={(event) => {
                if (key !== 'DEL' || !didLongClearRef.current || event.detail === 0) onDigitPress(key);
                didLongClearRef.current = false;
              }}
              onPointerDown={(event) => {
                if (key !== 'DEL' || event.button !== 0 || !event.isPrimary) return;
                didLongClearRef.current = false;
                cancelClearHold();
                clearHoldTimerRef.current = setTimeout(() => {
                  didLongClearRef.current = true;
                  onDigitPress('CLEAR');
                }, 420);
              }}
              onContextMenu={key === 'DEL' ? (event) => event.preventDefault() : undefined}
              onPointerUp={cancelClearHold}
              onPointerLeave={cancelClearHold}
              onPointerCancel={cancelClearHold}
              className={`h-full min-h-[36px] max-h-[68px] md:h-[58px] lg:h-full md:max-h-none rounded-2xl text-xl font-display font-semibold tabular-nums flex items-center justify-center tactile-press ${
                key === 'DEL'
                  ? theme.numpadKeyDelete
                  : key === '.'
                  ? theme.numpadKeySpecial
                  : theme.numpadKey
              }`}
            >
              {key === 'DEL' ? (
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 9.75 14.25 12m0 0 2.25 2.25M14.25 12l2.25-2.25M14.25 12 12 14.25m-2.58 4.92-6.374-6.375a1.125 1.125 0 0 1 0-1.59L9.42 4.83c.21-.211.497-.33.795-.33H19.5a2.25 2.25 0 0 1 2.25 2.25v10.5a2.25 2.25 0 0 1-2.25 2.25h-9.284c-.298 0-.585-.119-.795-.33Z"
                  />
                </svg>
              ) : (
                key
              )}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={onSubmitTransaction}
          className={`w-full py-2.5 sm:py-3 md:py-3.5 rounded-full font-display font-semibold text-sm tracking-wide inline-flex items-center justify-center gap-1.5 transition-all duration-150 tactile-press shrink-0 ${
            numericAmount <= 0 ? theme.ctaIdle : primaryBtnClass
          }`}
        >
          {isSplitActive ? (
            numericAmount > 0 && !splitPreview.invalid && !privacyMode ? (
              <span>Save Split · Mine {formatCurrencyAmount(splitPreview.myShare, activeCurrency)}</span>
            ) : (
              <>
                <span>Save Split</span>
                <Handshake className="w-4 h-4 shrink-0" aria-hidden="true" />
              </>
            )
          ) : entryType === 'transfer' ? (
            <>
              <span>Save Transfer</span>
              <ArrowLeftRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </>
          ) : entryType === 'income' ? (
            <>
              <span>Save Income</span>
              <ArrowDownLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
            </>
          ) : (
            <>
              <span>Save Expense</span>
              <ArrowUpRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </>
          )}
          {isCustomDate ? <span>· {dateChipLabel}</span> : null}
        </button>

        <div className={`hidden xl:flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl text-[11px] font-semibold shrink-0 ${theme.well} ${theme.textMuted}`}>
          <span><strong className={theme.textPrimary}>0–9 .</strong> Type</span>
          <span><strong className={theme.textPrimary}>⌫</strong> Del</span>
          <span><strong className={theme.textPrimary}>Esc</strong> Clear</span>
          <span><strong className={theme.textPrimary}>↵</strong> Save</span>
        </div>

        {renderRecentEntriesCard('hidden lg:flex xl:hidden lg:flex-1 lg:min-h-0', 8)}
      </div>

      {/* Desktop Right Activity & Period Pulse Column */}
      <div className="hidden xl:flex xl:flex-col xl:col-span-3 xl:min-h-0 xl:gap-3">
        {analyticsData && (() => {
          const pulseCurrency = analyticsData.activeCurrency || baseHome;
          const pulseSym = getCurrencyMeta(pulseCurrency).symbol;
          return (
            <div className={`p-3.5 rounded-3xl space-y-2.5 shrink-0 ${theme.card}`}>
              <div className="flex items-center justify-between gap-2">
                <span className={`text-[11px] font-display uppercase tracking-wider font-bold ${theme.textMuted}`}>
                  {analyticsData.windowLabel || 'Period'} Pulse
                  {hasMultipleCurrencies ? ` · ${pulseCurrency}` : ''}
                </span>
                {onSelectTab && (
                  <button
                    type="button"
                    onClick={() => {
                      playQuickChip();
                      onSelectTab('analytics');
                    }}
                    className={`inline-flex items-center gap-1 text-[10.5px] font-display font-bold tactile-press ${theme.textAccent}`}
                  >
                    <span>Insights</span>
                    <ArrowRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className={`p-2.5 rounded-2xl ${theme.well}`}>
                  <p className={`text-[10px] font-display font-bold uppercase ${theme.textMuted}`}>Spent</p>
                  <p className={`text-sm font-display font-bold tabular-nums truncate mt-0.5 ${theme.textPrimary}`}>
                    {privacyMode
                      ? `${pulseSym}••••`
                      : formatCurrencyAmount(Math.round(analyticsData.totalExpense || 0), pulseCurrency, {
                          maximumFractionDigits: 0
                        })}
                  </p>
                </div>
                <div className={`p-2.5 rounded-2xl ${theme.well}`}>
                  <p className={`text-[10px] font-display font-bold uppercase ${theme.textMuted}`}>Daily Avg</p>
                  <p className={`text-sm font-display font-bold tabular-nums truncate mt-0.5 ${theme.textAccent}`}>
                    {privacyMode
                      ? `${pulseSym}•••`
                      : `${formatCurrencyAmount(Math.round(analyticsData.dailyAvgExpense || 0), pulseCurrency, {
                          maximumFractionDigits: 0
                        })}/d`}
                  </p>
                </div>
              </div>

              {splitSummary?.totalPendingOwed > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    playQuickChip();
                    onSelectTab?.('wallets');
                  }}
                  className={`w-full px-3 py-2 rounded-2xl flex items-center justify-between gap-2 text-[11px] font-display font-bold tactile-press ${theme.transferSoft}`}
                >
                  <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                    <Handshake className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">Owed to you</span>
                  </span>
                  <span className="tabular-nums truncate max-w-[140px]">
                    {(splitSummary.pendingByCurrency?.length ? splitSummary.pendingByCurrency : [{ currency: baseHome, amount: splitSummary.totalPendingOwed }])
                      .map((entry) =>
                        privacyMode
                          ? `${getCurrencyMeta(entry.currency).symbol}•••`
                          : formatCurrencyAmount(entry.amount, entry.currency)
                      )
                      .join(' + ')}
                  </span>
                </button>
              )}
            </div>
          );
        })()}

        {renderRecentEntriesCard('flex flex-1 min-h-0', 12)}
      </div>

      <div
        aria-hidden="true"
        className="h-[calc(86px+var(--v-dock-bottom,10px))] md:h-[calc(76px+var(--v-dock-bottom,10px))] md:col-span-12 shrink-0 lg:hidden"
      />
    </div>
  );
}