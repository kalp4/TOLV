import React, { useMemo, useState } from 'react';
import { useLedgerState, useUiState, useWorkspaceActions } from '../hooks/useWorkspace';
import { ArrowLeftRight, Check, ChevronRight, Handshake, X, Zap } from 'lucide-react';
import { ACCOUNT_COLORS, getContrastInkColor } from '../constants';
import { formatCurrencyAmount, getCurrencyMeta, normalizeCurrencyCode, roundForCurrency } from '../currencies';
import {
  formatTimeOnly,
  getCategoryAccentColor,
  getCurrencyBucketAmount,
  getTransferReceiveAmount,
  isSettlementTx
} from '../analytics';
import { playQuickChip } from '../sounds';
import { AppIcon, CurrencyBadge } from './AppIcon';
import { EmptyState, SegmentedControl, SelectionChip, StatementDownloadButton } from './Controls';

const EMPTY_ARRAY = [];

const ACTIVITY_TYPE_FILTERS = [
  { id: 'all', label: 'All', ariaLabel: 'All transactions' },
  { id: 'expense', label: 'Out', ariaLabel: 'Expenses only' },
  { id: 'income', label: 'In', ariaLabel: 'Income only' },
  { id: 'transfer', label: <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />, ariaLabel: 'Transfers only' }
];

export function AccountsTab(props = {}) {
  const wsUi = useUiState();
  const wsLedger = useLedgerState();
  const wsActions = useWorkspaceActions();

  const theme = props.theme ?? wsUi?.theme;
  const isDark = props.isDark ?? wsUi?.isDark;
  const privacyMode = props.privacyMode ?? wsUi?.privacyMode;
  const tabTransitionClass = props.tabTransitionClass ?? wsUi?.tabTransitionClass;
  const accounts = props.accounts ?? wsLedger?.accounts ?? EMPTY_ARRAY;
  const homeCurrency = props.homeCurrency ?? wsLedger?.homeCurrency ?? 'INR';
  const currencySymbol = props.currencySymbol ?? wsLedger?.currencySymbol;
  const activityAccountFilter = props.activityAccountFilter ?? wsLedger?.activityAccountFilter;
  const setActivityAccountFilter = props.setActivityAccountFilter ?? wsActions?.setActivityAccountFilter;
  const activitySearch = props.activitySearch ?? wsLedger?.activitySearch;
  const setActivitySearch = props.setActivitySearch ?? wsActions?.setActivitySearch;
  const activityTypeFilter = props.activityTypeFilter ?? wsLedger?.activityTypeFilter;
  const setActivityTypeFilter = props.setActivityTypeFilter ?? wsActions?.setActivityTypeFilter;
  const activitySplitOnly = props.activitySplitOnly ?? wsLedger?.activitySplitOnly;
  const setActivitySplitOnly = props.setActivitySplitOnly ?? wsActions?.setActivitySplitOnly;
  const activityPersonFilter = props.activityPersonFilter ?? wsLedger?.activityPersonFilter ?? 'all';
  const setActivityPersonFilter = props.setActivityPersonFilter ?? wsActions?.setActivityPersonFilter ?? null;
  const onSettlePersonSplits = props.onSettlePersonSplits ?? wsActions?.settlePersonSplits ?? null;
  const onClearPersonSplits = props.onClearPersonSplits ?? wsActions?.clearPersonSplits ?? null;
  const splitSummary = props.splitSummary ?? wsLedger?.splitSummary;
  const matchingSummary = props.matchingSummary ?? wsLedger?.matchingSummary ?? null;
  const groupedTransactions = props.groupedTransactions ?? wsLedger?.groupedTransactions;
  const visibleCount = props.visibleCount ?? wsLedger?.visibleCount;
  const totalMatchedCount = props.totalMatchedCount ?? wsLedger?.totalMatchedCount;
  const hasMore = props.hasMore ?? wsLedger?.hasMoreActivity;
  const onLoadMore = props.onLoadMore ?? wsActions?.loadMoreActivity;
  const resolveTxCategory = props.resolveTxCategory ?? wsActions?.resolveTxCategory;
  const onOpenEditAccount = props.onOpenEditAccount ?? wsActions?.openEditAccountModal;
  const onOpenNewAccount = props.onOpenNewAccount ?? wsActions?.openNewAccountModal;
  const onOpenEditTransaction = props.onOpenEditTransaction ?? wsActions?.openEditTransactionModal;
  const onOpenStatement =
    props.onOpenStatement ??
    (() =>
      wsActions?.openStatementModal({
        initialAccountIds: activityAccountFilter !== 'all' ? [activityAccountFilter] : null
      }));
  const accountById = useMemo(() => new Map(accounts.map((item) => [item.id, item])), [accounts]);
  const baseHome = normalizeCurrencyCode(homeCurrency || currencySymbol, 'INR');
  const distinctCurrencies = useMemo(() => {
    const set = new Set(accounts.map((a) => normalizeCurrencyCode(a?.currency || baseHome, baseHome)));
    return set.size;
  }, [accounts, baseHome]);
  const hasMultipleCurrencies = distinctCurrencies > 1;

  const formatMoney = (value, code = baseHome, options = {}) => {
    const meta = getCurrencyMeta(code);
    return privacyMode ? `${meta.symbol}••••` : formatCurrencyAmount(value, meta.code, options);
  };

  const formatMultiCurrencyList = (entries, fallbackZero = true, prefix = '') => {
    if (!entries || entries.length === 0) {
      return fallbackZero ? formatMoney(0, baseHome) : '';
    }
    if (privacyMode) {
      return entries.map((e) => `${getCurrencyMeta(e.currency).symbol}••••`).join(' · ');
    }
    return entries
      .map((e) => {
        const amt = getCurrencyBucketAmount(e);
        return `${amt > 0 ? prefix : ''}${formatCurrencyAmount(amt, e.currency, { signed: !prefix })}`;
      })
      .join(' + ');
  };

  const [settlingPersonKey, setSettlingPersonKey] = useState(null);
  const [clearingPersonKey, setClearingPersonKey] = useState(null);
  const [settleWalletId, setSettleWalletId] = useState(() => accounts[0]?.id || '');
  const [settleAmountInput, setSettleAmountInput] = useState('');
  const [clearCurrencyOverride, setClearCurrencyOverride] = useState('');

  const personBalances = splitSummary?.personBalances || [];
  const selectedPerson =
    activityPersonFilter !== 'all'
      ? personBalances.find((p) => p.key === activityPersonFilter) || null
      : null;
  const selectedPersonPendingCurrencies = useMemo(() => {
    const list = selectedPerson?.pendingByCurrency?.map((c) => c.currency) || [];
    if (list.length > 0) return list;
    return selectedPerson?.currency ? [selectedPerson.currency] : [baseHome];
  }, [selectedPerson, baseHome]);
  const selectedPersonPrimaryCurrency = selectedPersonPendingCurrencies[0] || baseHome;
  const matchingSettleAccounts = useMemo(() => {
    const pendingSet = new Set(selectedPersonPendingCurrencies);
    const filtered = accounts.filter((w) => pendingSet.has(normalizeCurrencyCode(w?.currency || baseHome, baseHome)));
    return filtered.length > 0 ? filtered : accounts;
  }, [accounts, baseHome, selectedPersonPendingCurrencies]);
  const effectiveSettleWallet =
    matchingSettleAccounts.find((w) => w.id === settleWalletId) || matchingSettleAccounts[0] || null;
  const effectiveSettleCurrency = effectiveSettleWallet
    ? normalizeCurrencyCode(effectiveSettleWallet.currency || baseHome, baseHome)
    : selectedPersonPrimaryCurrency;
  const effectiveSettlePending =
    selectedPerson?.pendingByCurrency?.find((c) => c.currency === effectiveSettleCurrency) || null;
  const effectiveSettleMeta = getCurrencyMeta(effectiveSettleCurrency);
  const effectiveSettleStep =
    effectiveSettleMeta.decimals === 0 ? '1' : effectiveSettleMeta.decimals === 3 ? '0.001' : '0.01';
  const effectiveSettlePendingAmt = getCurrencyBucketAmount(effectiveSettlePending);
  const parsedPersonSettleAmt = roundForCurrency(
    parseFloat(settleAmountInput) || 0,
    effectiveSettleCurrency
  );
  const remainingPersonAfterSettle = roundForCurrency(
    Math.max(0, effectiveSettlePendingAmt - parsedPersonSettleAmt),
    effectiveSettleCurrency
  );
  const isPersonPartialSettle =
    Boolean(effectiveSettlePending) &&
    parsedPersonSettleAmt > 0 &&
    parsedPersonSettleAmt < effectiveSettlePendingAmt &&
    remainingPersonAfterSettle > 0;
  const activeClearCurrency = selectedPersonPendingCurrencies.includes(clearCurrencyOverride)
    ? clearCurrencyOverride
    : selectedPersonPrimaryCurrency;
  const activeClearEntry =
    selectedPerson?.pendingByCurrency?.find((c) => c.currency === activeClearCurrency) ||
    (selectedPerson && !selectedPerson.pendingByCurrency?.length
      ? { currency: activeClearCurrency, amount: selectedPerson.pendingOwed }
      : null);
  const activeClearAmount = getCurrencyBucketAmount(activeClearEntry);

  const hasAnyPendingSplits = Boolean(
    splitSummary?.pendingSplitCount > 0 || splitSummary?.totalPendingOwed > 0
  );

  const renderSplitBanner = (visibilityClass) =>
    (hasAnyPendingSplits || activitySplitOnly || personBalances.length > 0) && (
      <div className={`shrink-0 w-full ${visibilityClass} flex-col gap-1.5`}>
        {(hasAnyPendingSplits || activitySplitOnly) && (
          <button
            type="button"
            aria-pressed={activitySplitOnly}
            onClick={() => {
              playQuickChip();
              setActivitySplitOnly((prev) => {
                if (prev && setActivityPersonFilter) setActivityPersonFilter('all');
                return !prev;
              });
            }}
            className={`w-full px-3.5 py-2 rounded-2xl flex items-center justify-between gap-2 text-xs font-display font-bold tactile-press ${
              activitySplitOnly ? theme.pillActive : theme.card
            }`}
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <Handshake className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="truncate">
                Owed to you:{' '}
                <span className="tabular-nums">
                  {formatMultiCurrencyList(splitSummary.pendingByCurrency)}
                </span>
              </span>
              <span className={`shrink-0 whitespace-nowrap text-[10.5px] font-semibold ${activitySplitOnly ? 'opacity-80' : theme.textMuted}`}>
                · {splitSummary.pendingSplitCount} pending
              </span>
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10.5px] shrink-0 ${
                activitySplitOnly
                  ? `${theme.transferBadge} border ${theme.badgeBorder}`
                  : theme.textSecondary
              }`}
            >
              {activitySplitOnly ? (
                <span className="inline-flex items-center gap-1">
                  <span>Showing Pending</span>
                  <X className="w-3 h-3 shrink-0" aria-hidden="true" />
                </span>
              ) : (
                'Filter'
              )}
            </span>
          </button>
        )}

        {personBalances.length > 0 && setActivityPersonFilter && (
          <div className="flex items-center gap-1.5 overflow-x-auto touch-pan-x no-scrollbar -mx-3 px-3 -mt-2 pt-2 -mb-3 pb-4">
            {personBalances.map((person) => {
              const active = activityPersonFilter === person.key;
              return (
                <button
                  key={person.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    playQuickChip();
                    setSettlingPersonKey(null);
                    setClearingPersonKey(null);
                    setClearCurrencyOverride('');
                    setSettleAmountInput('');
                    setActivityPersonFilter(active ? 'all' : person.key);
                  }}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-display font-bold flex items-center gap-1.5 shrink-0 tactile-press ${
                    active ? theme.pillActive : theme.pillIdle
                  }`}
                >
                  <span>{person.name}</span>
                  <span
                    className={`tabular-nums ${
                      active
                        ? 'opacity-90'
                        : person.pendingCount > 0 || person.pendingOwed > 0
                        ? theme.transferText
                        : theme.incomeText
                    }`}
                  >
                    {person.pendingCount > 0 || person.pendingOwed > 0 ? (
                      formatMultiCurrencyList(
                        person.pendingByCurrency?.length
                          ? person.pendingByCurrency
                          : [{ currency: person.currency || baseHome, amount: person.pendingOwed }]
                      )
                    ) : (
                      <Check className="w-3 h-3 shrink-0" aria-hidden="true" />
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {selectedPerson &&
          (selectedPerson.pendingCount > 0 || selectedPerson.pendingOwed > 0) &&
          (onSettlePersonSplits || onClearPersonSplits) && (
          <div className={`p-2.5 rounded-2xl space-y-2 ${theme.card}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <span className={`font-display font-bold ${theme.textPrimary}`}>{selectedPerson.name}</span>{' '}
                <span className={`font-semibold ${theme.textMuted}`}>
                  owes{' '}
                  <strong className={`font-display tabular-nums ${theme.transferText}`}>
                    {formatMultiCurrencyList(
                      selectedPerson.pendingByCurrency?.length
                        ? selectedPerson.pendingByCurrency
                        : [{ currency: selectedPerson.currency || baseHome, amount: selectedPerson.pendingOwed }]
                    )}
                  </strong>{' '}
                  ({selectedPerson.pendingCount})
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {onClearPersonSplits && (
                  <button
                    type="button"
                    onClick={() => {
                      playQuickChip();
                      setSettlingPersonKey(null);
                      setClearCurrencyOverride(selectedPersonPrimaryCurrency);
                      setClearingPersonKey((prev) => (prev === selectedPerson.key ? null : selectedPerson.key));
                    }}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-display font-bold shrink-0 border tactile-press ${
                      clearingPersonKey === selectedPerson.key ? theme.pillActive : theme.pillIdle
                    }`}
                  >
                    {clearingPersonKey === selectedPerson.key ? (
                      'Cancel'
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <Check className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span>Clear</span>
                      </span>
                    )}
                  </button>
                )}
                {onSettlePersonSplits && (
                  <button
                    type="button"
                    onClick={() => {
                      playQuickChip();
                      setClearingPersonKey(null);
                      const defaultWallet = matchingSettleAccounts[0]?.id || accounts[0]?.id || '';
                      const resolvedWalletId =
                        settleWalletId && matchingSettleAccounts.some((w) => w.id === settleWalletId)
                          ? settleWalletId
                          : defaultWallet;
                      if (resolvedWalletId !== settleWalletId) {
                        setSettleWalletId(resolvedWalletId);
                      }
                      const walletCurr = normalizeCurrencyCode(
                        accounts.find((w) => w.id === resolvedWalletId)?.currency || selectedPersonPrimaryCurrency,
                        baseHome
                      );
                      const pendingEntry = selectedPerson.pendingByCurrency?.find((c) => c.currency === walletCurr);
                      const pendingAmt = pendingEntry
                        ? getCurrencyBucketAmount(pendingEntry)
                        : selectedPerson.pendingByCurrency?.length
                        ? 0
                        : selectedPerson.pendingOwed;
                      setSettleAmountInput(String(pendingAmt || ''));
                      setSettlingPersonKey((prev) => (prev === selectedPerson.key ? null : selectedPerson.key));
                    }}
                    className={`px-3 py-1 rounded-full text-[11px] font-display font-bold shrink-0 tactile-press ${
                      settlingPersonKey === selectedPerson.key ? theme.pillIdle : theme.primaryBtnIncome
                    }`}
                  >
                    {settlingPersonKey === selectedPerson.key ? (
                      'Cancel'
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <Handshake className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span>Settle</span>
                      </span>
                    )}
                  </button>
                )}
              </div>
            </div>

            {clearingPersonKey === selectedPerson.key && onClearPersonSplits && activeClearEntry && (
              <div className="space-y-2 pt-1.5 border-t border-dashed border-current/15 animate-tab">
                {selectedPersonPendingCurrencies.length > 1 && (
                  <div className="flex gap-1.5 overflow-x-auto touch-pan-x no-scrollbar -mx-3 px-3 -mt-2 pt-2 -mb-3 pb-4">
                    {selectedPerson.pendingByCurrency.map((c) => (
                      <SelectionChip
                        key={c.currency}
                        theme={theme}
                        active={activeClearCurrency === c.currency}
                        onClick={() => {
                          playQuickChip();
                          setClearCurrencyOverride(c.currency);
                        }}
                      >
                        <CurrencyBadge
                          code={c.currency}
                          variant="symbol"
                          active={activeClearCurrency === c.currency}
                          size="xs"
                          theme={theme}
                        />
                        <span>{c.currency}</span>
                        <span className="tabular-nums opacity-80">
                          {formatMoney(getCurrencyBucketAmount(c), c.currency, { signed: false })}
                        </span>
                      </SelectionChip>
                    ))}
                  </div>
                )}
                <p className={`text-[10.5px] font-medium text-center leading-snug ${theme.textMuted}`}>
                  Marks {selectedPerson.name} clear &amp; adds{' '}
                  <span className={`font-display font-bold tabular-nums ${theme.textPrimary}`}>
                    {formatMoney(activeClearAmount, activeClearCurrency, { signed: false })}
                  </span>{' '}
                  remaining to your share.
                </p>
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await onClearPersonSplits(selectedPerson, activeClearCurrency);
                    if (ok) setClearingPersonKey(null);
                  }}
                  className={`w-full py-2 rounded-full text-xs font-display font-bold inline-flex items-center justify-center gap-1 tactile-press ${theme.primaryBtnIncome}`}
                >
                  <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Confirm Clear · Mine +{formatMoney(activeClearAmount, activeClearCurrency, { signed: false })}</span>
                </button>
              </div>
            )}

            {settlingPersonKey === selectedPerson.key && accounts.length > 0 && (
              <div className="space-y-2 pt-1 border-t border-dashed border-current/15 animate-tab">
                <div className="flex gap-1.5 overflow-x-auto touch-pan-x no-scrollbar -mx-3 px-3 -mt-2 pt-2 -mb-3 pb-4">
                  {matchingSettleAccounts.map((w, index) => {
                    const wCurr = normalizeCurrencyCode(w.currency || baseHome, baseHome);
                    return (
                      <SelectionChip
                        key={w.id}
                        theme={theme}
                        active={(effectiveSettleWallet?.id || '') === w.id}
                        accentColor={w.color || ACCOUNT_COLORS[index % ACCOUNT_COLORS.length]}
                        onClick={() => {
                          playQuickChip();
                          setSettleWalletId(w.id);
                          if (wCurr !== effectiveSettleCurrency) {
                            const nextEntry = selectedPerson.pendingByCurrency?.find((c) => c.currency === wCurr);
                            const nextPending = nextEntry ? getCurrencyBucketAmount(nextEntry) : '';
                            setSettleAmountInput(String(nextPending));
                          }
                        }}
                      >
                        <AppIcon icon={w.icon} fallback="credit-card" className="w-3.5 h-3.5" />
                        <span>{w.name}</span>
                        {hasMultipleCurrencies && (
                          <span className="text-[10px] opacity-75">{wCurr}</span>
                        )}
                      </SelectionChip>
                    );
                  })}
                </div>

                {effectiveSettlePending && (
                  <div className={`flex items-center justify-between gap-2 px-3 py-1.5 rounded-2xl ${theme.input}`}>
                    <span className={`text-[11px] font-display font-bold shrink-0 ${theme.textMuted}`}>
                      Received ({effectiveSettleMeta.symbol})
                    </span>
                    <input
                      type="number"
                      step={effectiveSettleStep}
                      min={effectiveSettleStep}
                      max={effectiveSettlePendingAmt}
                      aria-label={`Amount received from ${selectedPerson.name}`}
                      value={settleAmountInput}
                      onChange={(e) => setSettleAmountInput(e.target.value)}
                      className="min-w-0 flex-1 max-w-[140px] text-right bg-transparent text-[16px] md:text-xs font-display font-bold tabular-nums focus:outline-none"
                    />
                  </div>
                )}

                {!effectiveSettlePending ? (
                  <button
                    type="button"
                    disabled
                    className={`w-full py-2 rounded-full text-xs font-display font-bold opacity-75 ${theme.pillIdle}`}
                  >
                    Select a {selectedPersonPrimaryCurrency} account
                  </button>
                ) : isPersonPartialSettle ? (
                  <div className="space-y-1.5">
                    <p className={`text-[10.5px] font-medium text-center leading-snug ${theme.textMuted}`}>
                      <span className={`font-display font-bold tabular-nums ${theme.transferText}`}>
                        {formatMoney(remainingPersonAfterSettle, effectiveSettleCurrency, { signed: false })}
                      </span>{' '}
                      left · Clear adds it to your share
                    </p>
                    <div className="grid grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          const targetWallet = effectiveSettleWallet?.id;
                          if (!targetWallet) return;
                          const ok = await onSettlePersonSplits(selectedPerson, targetWallet, {
                            amount: settleAmountInput,
                            clearRemaining: false
                          });
                          if (ok) setSettlingPersonKey(null);
                        }}
                        className={`py-2 px-3 rounded-full text-xs font-display font-bold truncate border tactile-press ${theme.pillIdle}`}
                      >
                        Partial +{formatMoney(parsedPersonSettleAmt, effectiveSettleCurrency, { signed: false })}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const targetWallet = effectiveSettleWallet?.id;
                          if (!targetWallet) return;
                          const ok = await onSettlePersonSplits(selectedPerson, targetWallet, {
                            amount: settleAmountInput,
                            clearRemaining: true
                          });
                          if (ok) setSettlingPersonKey(null);
                        }}
                        className={`py-2 px-3 rounded-full text-xs font-display font-bold inline-flex items-center justify-center gap-1 truncate tactile-press ${theme.primaryBtnIncome}`}
                      >
                        <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">+{formatMoney(parsedPersonSettleAmt, effectiveSettleCurrency, { signed: false })} &amp; Clear</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      const targetWallet = effectiveSettleWallet?.id;
                      if (!targetWallet) return;
                      const ok = await onSettlePersonSplits(selectedPerson, targetWallet, {
                        amount: settleAmountInput,
                        clearRemaining: false
                      });
                      if (ok) setSettlingPersonKey(null);
                    }}
                    className={`w-full py-2 rounded-full text-xs font-display font-bold tactile-press ${theme.primaryBtnIncome}`}
                  >
                    Confirm +{formatMoney(parsedPersonSettleAmt, effectiveSettleCurrency, { signed: false })}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );

  return (
    <div className={`flex-1 min-h-0 -mx-4 px-4 pt-1 -mt-1 flex flex-col gap-2.5 overflow-hidden lg:grid lg:grid-cols-12 lg:gap-5 xl:gap-6 lg:items-stretch ${tabTransitionClass}`}>
      <div className="contents lg:flex lg:flex-col lg:col-span-4 xl:col-span-5 lg:min-h-0 lg:gap-2.5">
        <div className="shrink-0 lg:shrink lg:flex-1 lg:min-h-0 lg:flex lg:flex-col space-y-1.5">
          <div className="flex items-center justify-between gap-2 shrink-0">
            <h3 className={`text-xs font-display font-bold uppercase tracking-wider truncate ${theme.textSecondary}`}>
              Accounts ({accounts.length})
            </h3>
            <div className="flex items-center gap-2 shrink-0">
              {activityAccountFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => {
                    playQuickChip();
                    setActivityAccountFilter('all');
                  }}
                  className={`text-[11px] font-display font-bold tactile-press ${theme.transferText}`}
                >
                  Show All
                </button>
              )}
              {onOpenStatement && accounts.length > 0 && (
                <StatementDownloadButton theme={theme} onClick={onOpenStatement} />
              )}
            </div>
          </div>

          <div className="flex gap-2.5 overflow-x-auto touch-pan-x overscroll-x-contain no-scrollbar -mx-3 px-3 -mt-1.5 pt-2 -mb-2.5 pb-4 md:grid md:grid-cols-2 md:gap-2.5 md:max-h-[340px] md:overflow-y-auto md:custom-scroll md:-mx-2 md:px-2 md:mt-0 md:pt-0.5 md:mb-0 md:pb-3 lg:flex lg:flex-col lg:flex-1 lg:min-h-0 lg:max-h-none lg:overflow-y-auto lg:overflow-x-hidden lg:pb-6 xl:grid xl:grid-cols-2 xl:auto-rows-max xl:gap-2.5">
            {accounts.map((account, index) => {
              const isFiltered = activityAccountFilter === account.id;
              const accent = account.color || ACCOUNT_COLORS[index % ACCOUNT_COLORS.length];
              const filteredInk = getContrastInkColor(accent, isDark);
              const acctCurrency = normalizeCurrencyCode(account.currency || baseHome, baseHome);
              const acctMeta = getCurrencyMeta(acctCurrency);
              const toggleFilter = () => {
                playQuickChip();
                setActivityAccountFilter((prev) => (prev === account.id ? 'all' : account.id));
              };

              return (
                <div
                  key={account.id}
                  style={{
                    backgroundColor: isFiltered ? accent : theme.surfaceHex
                  }}
                  className={`min-w-[176px] md:min-w-0 rounded-[20px] shrink-0 relative overflow-hidden ${
                    isFiltered ? theme.accountCardHero : `${theme.card} account-sheen`
                  }`}
                >
                  <button
                    type="button"
                    aria-pressed={isFiltered}
                    onClick={toggleFilter}
                    className="w-full h-full p-3.5 pt-4 flex flex-col justify-between text-left cursor-pointer tactile-press relative"
                  >
                    <div
                      aria-hidden="true"
                      className="absolute inset-x-0 top-0 h-1.5"
                      style={{ backgroundColor: isFiltered ? theme.inkHex : accent }}
                    />
                    <div className="flex items-center justify-between gap-2.5 pr-8 relative z-10 w-full">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-8 h-8 rounded-2xl flex items-center justify-center shrink-0 ${theme.iconBadge}`}
                          style={{
                            backgroundColor: isFiltered ? (isDark ? '#F7F8FA' : '#FFFFFF') : accent,
                            color: getContrastInkColor(isFiltered ? (isDark ? '#F7F8FA' : '#FFFFFF') : accent, isDark)
                          }}
                        >
                          <AppIcon icon={account.icon} fallback="credit-card" className="w-4 h-4" />
                        </span>
                        <span
                          style={isFiltered ? { color: filteredInk } : undefined}
                          className={`font-display font-bold text-xs truncate ${isFiltered ? '' : theme.textPrimary}`}
                        >
                          {account.name}
                        </span>
                      </div>
                    </div>

                    <div className="mt-3.5 relative z-10 flex items-end justify-between gap-2 w-full">
                      <div className="min-w-0">
                        <p
                          style={isFiltered ? { color: filteredInk } : undefined}
                          className={`font-display font-bold text-[15px] leading-tight tabular-nums truncate ${
                            isFiltered ? '' : theme.textPrimary
                          }`}
                        >
                          {formatMoney(account.balance || 0, acctCurrency, { minimumFractionDigits: acctMeta.decimals })}
                        </p>
                        <p
                          style={isFiltered ? { color: filteredInk, opacity: 0.78 } : undefined}
                          className={`text-[10.5px] font-semibold truncate mt-0.5 ${isFiltered ? '' : theme.textMuted}`}
                        >
                          {hasMultipleCurrencies ? `${account.type} · ${acctCurrency}` : account.type}
                        </p>
                      </div>
                      {isFiltered && (
                        <span
                          className={`text-[10.5px] px-2 py-0.5 rounded-full font-display font-bold shrink-0 ${theme.activeBadgeOnCard}`}
                        >
                          Active
                        </span>
                      )}
                    </div>
                  </button>

                  <button
                    type="button"
                    aria-label={`Edit ${account.name} account`}
                    title={`Edit ${account.name}`}
                    onClick={() => onOpenEditAccount(account)}
                    className={`absolute top-4 right-3.5 z-20 w-7 h-7 rounded-full border flex items-center justify-center shrink-0 transition-colors tactile-press ${theme.badgeBorder} ${
                      isFiltered ? theme.accountEditBtnActive : theme.accountEditBtnIdle
                    }`}
                  >
                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3" aria-hidden="true">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125"
                      />
                    </svg>
                  </button>
                </div>
              );
          })}

            <button
              type="button"
              onClick={onOpenNewAccount}
              className={`min-w-[118px] md:min-w-0 p-3 lg:py-3.5 rounded-[20px] border-2 border-dashed flex flex-col items-center justify-center gap-1 shrink-0 tactile-press ${theme.dashBorder} ${theme.textSecondary}`}
            >
              <span className="text-xl font-display font-bold">+</span>
              <span className="text-[11px] font-display font-bold">New Account</span>
            </button>
          </div>
        </div>

        {renderSplitBanner('hidden lg:flex')}
      </div>

      {/* Right Pane: Search, Filter & Transaction Feed */}
      <div className="contents lg:flex lg:flex-col lg:col-span-8 xl:col-span-7 lg:min-h-0 lg:gap-3">
        {/* Search and Type Filter Controls */}
        <div className="flex items-center gap-2 shrink-0">
          <div className={`flex-1 min-w-0 flex items-center gap-2 px-3.5 py-2 rounded-full ${theme.input}`}>
            <svg className={`w-4 h-4 shrink-0 ${theme.textMuted}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
            </svg>
            <input
              type="text"
              aria-label="Search transactions"
              placeholder="Search note, category..."
              value={activitySearch}
              onChange={(e) => setActivitySearch(e.target.value)}
              className="min-w-0 flex-1 w-full bg-transparent text-[16px] leading-snug font-medium focus:outline-none"
            />
            {activitySearch && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setActivitySearch('')}
                className={`p-1 shrink-0 rounded-full inline-flex items-center justify-center ${theme.textMuted}`}
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <SegmentedControl
            theme={theme}
            variant="compact"
            soundMode="chip"
            options={ACTIVITY_TYPE_FILTERS}
            value={activityTypeFilter}
            onChange={setActivityTypeFilter}
          />
        </div>

        {matchingSummary && (
          <div className="hidden lg:grid lg:grid-cols-3 gap-2.5 shrink-0">
            <div className={`px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2 ${theme.card}`}>
              <span className={`shrink-0 text-[10.5px] font-display font-bold uppercase tracking-wider ${theme.textMuted}`}>
                Outflow
              </span>
              <span className={`min-w-0 text-sm font-display font-bold tabular-nums truncate ${theme.expenseText}`}>
                {matchingSummary.byCurrency?.length > 1
                  ? formatMultiCurrencyList(
                      matchingSummary.byCurrency
                        .filter((c) => c.outflow > 0)
                        .map((c) => ({ currency: c.currency, amount: c.outflow })),
                      true,
                      '-'
                    )
                  : privacyMode
                  ? `${getCurrencyMeta(matchingSummary.currency || baseHome).symbol}••••`
                  : `${matchingSummary.outflow > 0 ? '-' : ''}${formatCurrencyAmount(matchingSummary.outflow, matchingSummary.currency || baseHome, { signed: false })}`}
              </span>
            </div>
            <div className={`px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2 ${theme.card}`}>
              <span className={`shrink-0 text-[10.5px] font-display font-bold uppercase tracking-wider ${theme.textMuted}`}>
                Inflow
              </span>
              <span className={`min-w-0 text-sm font-display font-bold tabular-nums truncate ${theme.incomeText}`}>
                {matchingSummary.byCurrency?.length > 1
                  ? formatMultiCurrencyList(
                      matchingSummary.byCurrency
                        .filter((c) => c.inflow > 0)
                        .map((c) => ({ currency: c.currency, amount: c.inflow })),
                      true,
                      '+'
                    )
                  : privacyMode
                  ? `${getCurrencyMeta(matchingSummary.currency || baseHome).symbol}••••`
                  : `+${formatCurrencyAmount(matchingSummary.inflow, matchingSummary.currency || baseHome, { signed: false })}`}
              </span>
            </div>
            <div className={`px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2 ${theme.card}`}>
              <span className={`shrink-0 text-[10.5px] font-display font-bold uppercase tracking-wider ${theme.textMuted}`}>
                {matchingSummary.byCurrency?.length > 1 ? 'Net by Currency' : matchingSummary.isAccountScoped ? 'Account Net' : 'Period Net'}
              </span>
              <span
                className={`min-w-0 text-sm font-display font-bold tabular-nums truncate ${
                  matchingSummary.byCurrency?.length > 1
                    ? matchingSummary.byCurrency.every((c) => c.net >= 0) && matchingSummary.byCurrency.some((c) => c.net > 0)
                      ? theme.incomeText
                      : matchingSummary.byCurrency.every((c) => c.net < 0)
                      ? theme.expenseText
                      : theme.textPrimary
                    : matchingSummary.net > 0
                    ? theme.incomeText
                    : matchingSummary.net < 0
                    ? theme.expenseText
                    : theme.textPrimary
                }`}
              >
                {matchingSummary.byCurrency?.length > 1
                  ? matchingSummary.byCurrency
                      .map((c) =>
                        privacyMode
                          ? `${getCurrencyMeta(c.currency).symbol}••••`
                          : `${c.net > 0 ? '+' : c.net < 0 ? '-' : ''}${formatCurrencyAmount(Math.abs(c.net), c.currency, { signed: false })}`
                      )
                      .join(' · ')
                  : privacyMode
                  ? `${getCurrencyMeta(matchingSummary.currency || baseHome).symbol}••••`
                  : `${matchingSummary.net > 0 ? '+' : matchingSummary.net < 0 ? '-' : ''}${formatCurrencyAmount(
                      Math.abs(matchingSummary.net),
                      matchingSummary.currency || baseHome,
                      { signed: false }
                    )}`}
              </span>
            </div>
          </div>
        )}

        {/* Transaction Feed */}
        <div className="flex-1 min-h-0 custom-scroll space-y-3 pb-[calc(96px+var(--v-dock-bottom,10px))] lg:pb-6">
        {renderSplitBanner('flex lg:hidden')}
        {groupedTransactions.length === 0 ? (
          <EmptyState
            theme={theme}
            icon={activitySplitOnly ? 'handshake' : 'receipt'}
            title={
              activitySplitOnly
                ? 'No unsettled splits'
                : activitySearch
                ? 'No matching entries'
                : 'No activity yet'
            }
            subtitle={
              activitySplitOnly
                ? 'All split expenses are settled, or clear the pending filter to view all activity.'
                : activitySearch
                ? 'Adjust your search query or clear the active account filter.'
                : 'Log your first expense, income, or transfer from the Keypad.'
            }
          />
        ) : (
          groupedTransactions.map((group) => {
            const groupCurrencies = group.netByCurrency || [];
            const singleGroupCurrency = groupCurrencies[0]?.currency || group.fallbackCurrency || baseHome;
            const singleGroupNet = groupCurrencies.length === 1 ? groupCurrencies[0].net : group.netSpend;
            return (
            <div key={group.label} className="space-y-1.5">
              <div className={`sticky top-0 z-10 py-1 ${theme.stickyHeader}`}>
                <div
                  className={`py-1.5 px-3 rounded-full flex items-center justify-between gap-2 text-[11px] font-display font-bold ${theme.cardSubtle}`}
                >
                  <span className={`shrink-0 ${theme.textSecondary}`}>{group.label}</span>
                  <span className={`min-w-0 truncate tabular-nums ${groupCurrencies.length === 1 && singleGroupNet > 0 ? theme.incomeText : theme.textMuted}`}>
                    {groupCurrencies.length > 1
                      ? groupCurrencies
                          .map((c) =>
                            privacyMode
                              ? `${getCurrencyMeta(c.currency).symbol}•••`
                              : `${c.net > 0 ? '+' : c.net < 0 ? '-' : ''}${formatCurrencyAmount(Math.abs(c.net), c.currency, { signed: false })}`
                          )
                          .join(' · ')
                      : privacyMode
                      ? `${getCurrencyMeta(singleGroupCurrency).symbol}•••`
                      : `${singleGroupNet > 0 ? '+' : singleGroupNet < 0 ? '-' : ''}${formatCurrencyAmount(
                          Math.abs(singleGroupNet),
                          singleGroupCurrency,
                          { signed: false }
                        )}`}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5 xl:space-y-0 xl:grid xl:grid-cols-2 xl:gap-2">

              {group.items.map((tx, index) => {
                const sourceAccount = accountById.get(tx.wallet_id);
                const destinationAccount = accountById.get(tx.to_wallet_id);
                const txCurrency = normalizeCurrencyCode(tx.currency || sourceAccount?.currency || baseHome, baseHome);
                const destCurrency = normalizeCurrencyCode(destinationAccount?.currency || txCurrency, txCurrency);
                const isCrossCurrencyTransfer =
                  tx.type === 'transfer' && Boolean(destinationAccount) && txCurrency !== destCurrency;
                const receiveAmount = isCrossCurrencyTransfer ? getTransferReceiveAmount(tx) : Number(tx.amount || 0);
                const { category, cleanNote } = resolveTxCategory(tx);
                const isSettlement = isSettlementTx(tx);
                const splitInfo = splitSummary?.splitInfoById?.get(tx.id) || null;
                const splitCurrency = splitInfo?.currency || txCurrency;
                const badgeColor =
                  tx.type === 'transfer'
                    ? theme.transferHex
                    : isSettlement
                    ? theme.infoHex
                    : tx.type === 'income'
                    ? theme.incomeHex
                    : getCategoryAccentColor(category, index);

                return (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => onOpenEditTransaction(tx)}
                    className={`w-full p-3 rounded-2xl flex items-center justify-between gap-2 text-left cursor-pointer tactile-press ${theme.listRow}`}
                  >
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${theme.iconBadge}`}
                        style={{ backgroundColor: badgeColor, color: getContrastInkColor(badgeColor, isDark) }}
                      >
                        <AppIcon
                          icon={
                            tx.type === 'transfer'
                              ? 'arrow-left-right'
                              : isSettlement
                              ? 'handshake'
                              : category?.icon || (tx.type === 'income' ? 'arrow-down-left' : 'arrow-up-right')
                          }
                          fallback={tx.type === 'income' ? 'arrow-down-left' : 'arrow-up-right'}
                          className="w-[18px] h-[18px]"
                        />
                      </div>
                      <div className="flex-1 min-w-0 space-y-0.5">
                        <p className={`text-xs font-display font-bold truncate ${theme.textPrimary}`}>
                          {tx.type === 'transfer'
                            ? `${sourceAccount?.name || 'Account'} → ${destinationAccount?.name || 'Account'}`
                            : cleanNote ||
                              (isSettlement ? 'Split Payback' : category?.name) ||
                              (tx.type === 'income' ? 'Income' : 'Expense')}
                        </p>
                        <div className={`flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] font-medium ${theme.textMuted}`}>
                          <span className="truncate max-w-full">
                            {tx.type === 'transfer' ? cleanNote || 'Transfer' : sourceAccount?.name || 'Account'}
                            {tx.type !== 'transfer' && cleanNote && category?.name && !isSettlement ? ` · ${category.name}` : ''}
                            {tx.created_at ? ` · ${formatTimeOnly(tx.created_at)}` : ''}
                          </span>
                          {tx.pendingSync && (
                            <span
                              className={`text-[9.5px] leading-tight px-1.5 py-0.5 rounded-full border font-display font-bold shrink-0 ${theme.transferBadge} ${theme.badgeBorder}`}
                            >
                              Queued
                            </span>
                          )}
                          {tx.source === 'shortcut' && (
                            <span
                              className={`text-[9.5px] leading-tight px-1.5 py-0.5 rounded-full border font-display font-bold inline-flex items-center gap-0.5 shrink-0 ${theme.accentBadge} ${theme.badgeBorder}`}
                            >
                              <Zap className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                              <span>Shortcut</span>
                            </span>
                          )}
                          {isSettlement && (
                            <span
                              className={`text-[9.5px] leading-tight px-1.5 py-0.5 rounded-full border font-display font-bold inline-flex items-center gap-0.5 shrink-0 ${theme.infoSoft} ${theme.infoSoftBorder}`}
                            >
                              <Handshake className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                              <span>Payback</span>
                            </span>
                          )}
                          {splitInfo && (
                            <span
                              className={`text-[9.5px] leading-tight px-1.5 py-0.5 rounded-full border font-display font-bold inline-flex items-center gap-0.5 shrink-0 tabular-nums ${
                                splitInfo.pendingOwed > 0
                                  ? `${theme.transferBadge} ${theme.badgeBorder}`
                                  : `${theme.incomeSoft} ${theme.incomeSoftBorder}`
                              }`}
                            >
                              {splitInfo.pendingOwed > 0 ? (
                                <>
                                  <Handshake className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                                  <span>
                                    {splitInfo.splitWith ? `${splitInfo.splitWith} · ` : ''}
                                    {formatMoney(splitInfo.pendingOwed, splitCurrency)} owed
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Check className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                                  <span>{splitInfo.splitWith ? `${splitInfo.splitWith} settled` : 'Settled'}</span>
                                </>
                              )}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 pl-1.5">
                      <div className="text-right">
                        <span
                          className={`block text-xs font-display font-bold tabular-nums ${
                            isCrossCurrencyTransfer ? 'whitespace-normal break-words leading-tight max-w-[140px] sm:max-w-none' : 'whitespace-nowrap'
                          } ${
                            tx.type === 'income'
                              ? theme.incomeText
                              : tx.type === 'transfer'
                              ? theme.transferText
                              : theme.textPrimary
                          }`}
                        >
                          {privacyMode
                            ? `${getCurrencyMeta(txCurrency).symbol}•••`
                            : isCrossCurrencyTransfer
                            ? `-${formatMoney(tx.amount || 0, txCurrency, { signed: false })} → +${formatMoney(receiveAmount, destCurrency, { signed: false })}`
                            : `${
                                tx.type === 'income'
                                  ? '+'
                                  : tx.type === 'expense'
                                  ? '-'
                                  : activityAccountFilter !== 'all' && tx.wallet_id !== tx.to_wallet_id
                                  ? tx.to_wallet_id === activityAccountFilter
                                    ? '+'
                                    : '-'
                                  : ''
                              }${formatMoney(tx.amount || 0, txCurrency, { signed: false })}`}
                        </span>
                        {splitInfo && (
                          <span className={`block text-[10px] font-semibold tabular-nums ${theme.textMuted}`}>
                            Mine {formatMoney(splitInfo.myShare, splitCurrency)}
                          </span>
                        )}
                      </div>
                      <ChevronRight className={`w-4 h-4 opacity-45 shrink-0 ${theme.textMuted}`} aria-hidden="true" />
                    </div>
                  </button>
                );
              })}
              </div>
            </div>
            );
          })
        )}

          {hasMore && (
            <button
              type="button"
              onClick={() => {
                playQuickChip();
                onLoadMore();
              }}
              className={`w-full py-2.5 rounded-full text-xs font-display font-bold tactile-press ${theme.pillIdle}`}
            >
              Show more ({visibleCount} of {totalMatchedCount})
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
