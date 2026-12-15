import React, { useMemo, useState } from 'react';
import { formatCurrencyAmount, getCurrencyMeta, normalizeCurrencyCode } from '../currencies';
import { useWorkspaceActions, useWorkspaceState } from '../hooks/useWorkspace';
import { getCurrencyBucketAmount } from '../analytics';
import { EmptyState } from './Controls';
import { InsightsControls } from './insights/InsightsControls';
import { OverviewCards } from './insights/OverviewCards';
import { CategoryBreakdown } from './insights/CategoryBreakdown';
import { BudgetVelocitySection } from './insights/BudgetVelocitySection';
import { SplitsSection } from './insights/SplitsSection';

export function InsightsTab(props = {}) {
  const wsState = useWorkspaceState();
  const wsActions = useWorkspaceActions();

  const theme = props.theme ?? wsState.theme;
  const isDark = props.isDark ?? wsState.isDark;
  const privacyMode = props.privacyMode ?? wsState.privacyMode;
  const tabTransitionClass = props.tabTransitionClass ?? wsState.tabTransitionClass;
  const analyticsRange = props.analyticsRange ?? wsState.analyticsRange;
  const setAnalyticsRange = props.setAnalyticsRange ?? wsActions.setAnalyticsRange;
  const customStartDate = props.customStartDate ?? wsState.customStartDate;
  const setCustomStartDate = props.setCustomStartDate ?? wsActions.setCustomStartDate;
  const customEndDate = props.customEndDate ?? wsState.customEndDate;
  const setCustomEndDate = props.setCustomEndDate ?? wsActions.setCustomEndDate;
  const analyticsData = props.analyticsData ?? wsState.analyticsData;
  const splitSummary = props.splitSummary ?? wsState.splitSummary;
  const homeCurrency = props.homeCurrency ?? wsState?.homeCurrency ?? 'INR';
  const onSelectCurrency = props.onSelectCurrency ?? wsActions?.setAnalyticsCurrency ?? null;
  const fxRates = props.fxRates ?? wsState?.fxRates ?? null;
  const fxRatesUpdatedAt = props.fxRatesUpdatedAt ?? wsState?.fxRatesUpdatedAt ?? '';
  const selectedDonutCatId = props.selectedDonutCatId ?? wsState.selectedDonutCatId;
  const setSelectedDonutCatId = props.setSelectedDonutCatId ?? wsActions.setSelectedDonutCatId;
  const selectedBarIdx = props.selectedBarIdx ?? wsState.selectedBarIdx;
  const setSelectedBarIdx = props.setSelectedBarIdx ?? wsActions.setSelectedBarIdx;
  const accounts = props.accounts ?? wsState.accounts;
  const resolveTxCategory = props.resolveTxCategory ?? wsActions.resolveTxCategory;
  const onOpenEditTransaction = props.onOpenEditTransaction ?? wsActions.openEditTransactionModal;
  const onOpenStatement =
    props.onOpenStatement ??
    (() => {
      const currencyAccts =
        analyticsData?.availableCurrencies?.length > 1 && analyticsData?.activeCurrency
          ? accounts
              .filter(
                (a) =>
                  normalizeCurrencyCode(a.currency || homeCurrency, homeCurrency) ===
                  analyticsData.activeCurrency
              )
              .map((a) => a.id)
          : null;
      wsActions.openStatementModal({
        initialRange: analyticsRange,
        initialCustomStart: customStartDate,
        initialCustomEnd: customEndDate,
        initialAccountIds: currencyAccts
      });
    });
  const [activeSection, setActiveSection] = useState('overview');
  const [selectedBalanceIdx, setSelectedBalanceIdx] = useState(null);
  const [focusedSankeyId, setFocusedSankeyId] = useState(null);

  const accountById = useMemo(() => new Map(accounts.map((item) => [item.id, item])), [accounts]);
  const activeCurrency = analyticsData?.activeCurrency || homeCurrency || 'INR';
  const activeCurrencyMeta = getCurrencyMeta(activeCurrency);
  const homeCurrencyMeta = getCurrencyMeta(homeCurrency);
  const availableCurrencies = analyticsData?.availableCurrencies;
  const currencyList = useMemo(() => availableCurrencies || [], [availableCurrencies]);
  const hasMultipleCurrencies = currencyList.length > 1 || activeCurrency !== homeCurrencyMeta.code;

  const formatAmount = (value, options = { maximumFractionDigits: 0 }, code = activeCurrency) => {
    const symbol = getCurrencyMeta(code).symbol;
    return privacyMode ? `${symbol}••••` : formatCurrencyAmount(value, code, options);
  };

  const formatCompactNumber = (value) => {
    if (privacyMode) return '••';
    if (activeCurrency === 'INR') {
      if (Math.abs(value) >= 100000) return `${(value / 100000).toFixed(1)}L`;
      if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}k`;
      return String(Math.round(value));
    }
    if (Math.abs(value) >= 1000000) return `${(value / 1000000).toFixed(1)}M`;
    if (Math.abs(value) >= 1000) return `${(value / 1000).toFixed(1)}k`;
    return String(Math.round(value));
  };

  const activeCurrencyPendingOwed = useMemo(() => {
    const entry = (splitSummary?.pendingByCurrency || []).find((c) => c.currency === activeCurrency);
    if (entry) return entry.amount;
    return currencyList.length <= 1 ? splitSummary?.totalPendingOwed || 0 : 0;
  }, [splitSummary, activeCurrency, currencyList.length]);

  const activeCurrencyPersonSplits = useMemo(
    () =>
      (splitSummary?.personBalances || [])
        .map((person) => {
          const curEntry = (person.pendingByCurrency || []).find((c) => c.currency === activeCurrency);
          const pending = curEntry
            ? getCurrencyBucketAmount(curEntry)
            : currencyList.length <= 1
            ? person.pendingOwed
            : 0;
          return { ...person, activePending: pending };
        })
        .filter((p) => p.activePending > 0),
    [splitSummary, activeCurrency, currencyList.length]
  );

  const handleResetSelection = (reason) => {
    if (reason === 'currency') setSelectedDonutCatId(null);
    setSelectedBarIdx(null);
    setSelectedBalanceIdx(null);
    if (reason === 'currency') setFocusedSankeyId(null);
  };

  const scrollPaddingClass = 'pb-[calc(96px+var(--v-dock-bottom,10px))] lg:pb-6';

  return (
    <div className={`flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden ${tabTransitionClass}`}>
      <InsightsControls
        theme={theme}
        analyticsRange={analyticsRange}
        setAnalyticsRange={setAnalyticsRange}
        customStartDate={customStartDate}
        setCustomStartDate={setCustomStartDate}
        customEndDate={customEndDate}
        setCustomEndDate={setCustomEndDate}
        activeSection={activeSection}
        setActiveSection={setActiveSection}
        availableCurrencies={currencyList}
        activeCurrency={activeCurrency}
        activeCurrencyMeta={activeCurrencyMeta}
        homeCurrency={homeCurrency}
        homeCurrencyMeta={homeCurrencyMeta}
        hasMultipleCurrencies={hasMultipleCurrencies}
        fxRates={fxRates}
        fxRatesUpdatedAt={fxRatesUpdatedAt}
        formatAmount={formatAmount}
        onSelectCurrency={onSelectCurrency}
        onResetSelection={handleResetSelection}
        onOpenStatement={onOpenStatement}
      />

      {activeSection === 'overview' && (
        <OverviewCards
          theme={theme}
          analyticsRange={analyticsRange}
          analyticsData={analyticsData}
          activeCurrencyPendingOwed={activeCurrencyPendingOwed}
          selectedBarIdx={selectedBarIdx}
          setSelectedBarIdx={setSelectedBarIdx}
          selectedBalanceIdx={selectedBalanceIdx}
          setSelectedBalanceIdx={setSelectedBalanceIdx}
          setSelectedDonutCatId={setSelectedDonutCatId}
          setActiveSection={setActiveSection}
          formatAmount={formatAmount}
          formatCompactNumber={formatCompactNumber}
          scrollPaddingClass={scrollPaddingClass}
        />
      )}

      {activeSection === 'spending' && (
        <div key="insights-spending" className={`flex-1 min-h-0 custom-scroll pt-0.5 space-y-3 animate-tab ${scrollPaddingClass}`}>
          {analyticsData.categoryBreakdown.length === 0 && analyticsData.budgetedCategories.length === 0 ? (
            <EmptyState
              theme={theme}
              icon="donut"
              title="No expenses in this period"
              subtitle={`No expenses were logged during ${analyticsData.windowLabel}.`}
            />
          ) : (
            <div className="space-y-3 md:space-y-0 md:grid md:grid-cols-2 md:gap-4 md:items-start xl:grid-cols-12">
              <CategoryBreakdown
                theme={theme}
                isDark={isDark}
                categoryBreakdown={analyticsData.categoryBreakdown}
                selectedDonutCatId={selectedDonutCatId}
                setSelectedDonutCatId={setSelectedDonutCatId}
                activeCurrency={activeCurrency}
                homeCurrencyCode={homeCurrencyMeta.code}
                resolveTxCategory={resolveTxCategory}
                onOpenEditTransaction={onOpenEditTransaction}
                formatAmount={formatAmount}
              />
              <BudgetVelocitySection
                theme={theme}
                isDark={isDark}
                analyticsData={analyticsData}
                activeCurrency={activeCurrency}
                homeCurrencyCode={homeCurrencyMeta.code}
                accountById={accountById}
                resolveTxCategory={resolveTxCategory}
                onOpenEditTransaction={onOpenEditTransaction}
                formatAmount={formatAmount}
              />
            </div>
          )}
        </div>
      )}

      {activeSection === 'cashflow' && (
        <SplitsSection
          theme={theme}
          isDark={isDark}
          analyticsData={analyticsData}
          activeCurrencyPendingOwed={activeCurrencyPendingOwed}
          activeCurrencyPersonSplits={activeCurrencyPersonSplits}
          focusedSankeyId={focusedSankeyId}
          setFocusedSankeyId={setFocusedSankeyId}
          formatAmount={formatAmount}
          scrollPaddingClass={scrollPaddingClass}
        />
      )}
    </div>
  );
}
