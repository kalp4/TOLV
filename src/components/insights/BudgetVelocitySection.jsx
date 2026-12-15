import React from 'react';
import { ChevronRight, Handshake } from 'lucide-react';
import { getContrastInkColor } from '../../constants';
import { formatDayGroupLabel, getCategoryAccentColor, getPersonalExpenseAmount, isSplitExpense } from '../../analytics';
import { AppIcon } from '../AppIcon';

function BudgetVelocityBar({ theme, percentage, markerPct, status }) {
  const fillClass =
    status === 'over'
      ? theme.expenseBar
      : status === 'fast' || status === 'watch'
      ? theme.transferBar
      : theme.incomeBar;
  const clampedMarker = markerPct > 0 && markerPct < 100 ? markerPct : null;

  return (
    <div className={`relative w-full h-3 rounded-full overflow-visible p-0.5 ${theme.trackBg}`}>
      <div className="w-full h-full rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 spring-ease ${fillClass}`}
          style={{ width: `${percentage > 0 ? Math.min(100, Math.max(5, percentage)) : 0}%` }}
        />
      </div>
      {clampedMarker !== null && (
        <div
          aria-hidden="true"
          title={`Month elapsed: ${clampedMarker}%`}
          className="pointer-events-none absolute -top-0.5 -bottom-0.5 w-[2px] rounded-full z-10"
          style={{
            left: `calc(${clampedMarker}% - 1px)`,
            backgroundColor: theme.textPrimaryHex,
            boxShadow: `0 0 0 1px ${theme.outlineHex}`
          }}
        />
      )}
    </div>
  );
}

export function BudgetVelocitySection({
  theme,
  isDark,
  analyticsData,
  activeCurrency,
  homeCurrencyCode,
  accountById,
  resolveTxCategory,
  onOpenEditTransaction,
  formatAmount
}) {
  const subtleWellClass = theme.well;
  const maxMerchantAmount = Math.max(...(analyticsData.topMerchants || []).map((m) => m.amount), 1);

  return (
    <div className="space-y-3 md:space-y-4 xl:col-span-6">
      {analyticsData.budgetedCategories.length > 0 && activeCurrency === homeCurrencyCode && (
        <div className={`p-4 rounded-3xl space-y-3 ${theme.card}`}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h4 className={`text-xs font-display font-bold ${theme.textPrimary}`}>Monthly Budgets</h4>
              <p className={`text-[10.5px] font-semibold ${theme.textMuted}`}>
                Tick = Today ({analyticsData.monthElapsedPct}% elapsed · {analyticsData.remainingDaysInMonth}d left)
              </p>
            </div>
            <span className={`text-[11px] font-display font-bold tabular-nums shrink-0 ${theme.textAccent}`}>
              {formatAmount(analyticsData.totalBudgetSpent)} / {formatAmount(analyticsData.totalBudgetLimit)}
            </span>
          </div>
          <div className="space-y-2.5">
            {analyticsData.budgetedCategories.map((item) => {
              const paceLabel =
                item.paceStatus === 'over'
                  ? `Over ${formatAmount(item.overBy)}`
                  : item.paceStatus === 'fast'
                  ? `Fast · ${formatAmount(item.safeDailyLimit)}/d`
                  : item.paceStatus === 'watch'
                  ? `Watch · ${formatAmount(item.safeDailyLimit)}/d`
                  : `${formatAmount(item.safeDailyLimit)}/d left`;
              const paceBadgeClass =
                item.paceStatus === 'over'
                  ? theme.expenseSoft
                  : item.paceStatus === 'fast' || item.paceStatus === 'watch'
                  ? theme.transferSoft
                  : theme.incomeSoft;

              return (
                <div key={item.id} className={`p-2.5 rounded-2xl space-y-1.5 ${subtleWellClass}`}>
                  <div className="flex items-center justify-between text-xs tabular-nums gap-2">
                    <span className={`inline-flex items-center gap-1.5 min-w-0 font-display font-bold truncate ${theme.textPrimary}`}>
                      <AppIcon icon={item.icon} className="w-3.5 h-3.5" />
                      <span className="truncate">{item.name}</span>
                    </span>
                    <span className={`text-[10.5px] px-2 py-0.5 rounded-full font-display font-bold shrink-0 ${paceBadgeClass}`}>
                      {paceLabel}
                    </span>
                  </div>
                  <BudgetVelocityBar
                    theme={theme}
                    percentage={item.pct}
                    markerPct={analyticsData.monthElapsedPct}
                    status={item.paceStatus}
                  />
                  <div className={`flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px] font-semibold tabular-nums ${theme.textMuted}`}>
                    <span>{formatAmount(item.spent)} spent</span>
                    <span>
                      {item.pct}% of {formatAmount(item.limit)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {analyticsData.topMerchants?.length > 0 && (
        <div className={`p-4 rounded-3xl space-y-2.5 ${theme.card}`}>
          <div className="flex items-center justify-between">
            <h4 className={`text-xs font-display font-bold ${theme.textPrimary}`}>Top Merchants &amp; Notes</h4>
            <span className={`text-[11px] font-semibold ${theme.textMuted}`}>By total spend</span>
          </div>
          <div className="space-y-2">
            {analyticsData.topMerchants.map((merchant) => (
              <div key={merchant.key} className="space-y-1">
                <div className="flex items-center justify-between text-xs gap-2 tabular-nums">
                  <span className={`min-w-0 flex-1 font-display font-bold truncate flex items-center gap-1.5 ${theme.textPrimary}`}>
                    <AppIcon icon={merchant.categoryIcon} fallback="receipt" className="w-3.5 h-3.5" />
                    <span className="truncate">{merchant.name}</span>
                    <span className={`shrink-0 text-[10.5px] font-semibold ${theme.textMuted}`}>
                      ({merchant.count}×)
                    </span>
                  </span>
                  <span className={`font-display font-bold shrink-0 ${theme.textPrimary}`}>
                    {formatAmount(merchant.amount)}
                  </span>
                </div>
                <div className={`w-full h-1.5 rounded-full overflow-hidden ${theme.trackBg}`}>
                  <div
                    className={`h-full rounded-full ${theme.expenseBar}`}
                    style={{ width: `${Math.max(5, Math.round((merchant.amount / maxMerchantAmount) * 100))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {analyticsData.topExpenses.length > 0 && (
        <div className={`p-4 rounded-3xl space-y-2.5 ${theme.card}`}>
          <div className="flex items-center justify-between">
            <h4 className={`text-xs font-display font-bold ${theme.textPrimary}`}>Largest Expenses</h4>
            <span className={`text-[11px] font-semibold ${theme.textMuted}`}>Tap to edit</span>
          </div>
          <div className="space-y-2">
            {analyticsData.topExpenses.map((tx, index) => {
              const account = accountById.get(tx.wallet_id);
              const { category, cleanNote } = resolveTxCategory(tx);
              const personalAmt = getPersonalExpenseAmount(tx);
              const isSplit = isSplitExpense(tx);
              const badgeBg = getCategoryAccentColor(category, index);
              return (
                <button
                  key={tx.id}
                  type="button"
                  onClick={() => onOpenEditTransaction(tx)}
                  className={`w-full p-2.5 rounded-2xl flex items-center justify-between text-left cursor-pointer tactile-press ${theme.listRow}`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-9 h-9 rounded-2xl flex items-center justify-center shrink-0 ${theme.iconBadge}`}
                      style={{ backgroundColor: badgeBg, color: getContrastInkColor(badgeBg, isDark) }}
                    >
                      <AppIcon icon={category?.icon || 'arrow-up-right'} fallback="arrow-up-right" className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className={`text-xs font-display font-bold truncate ${theme.textPrimary}`}>
                        {cleanNote || category?.name || 'Expense'}
                      </p>
                      <p className={`text-[11px] font-semibold truncate flex items-center gap-1 ${theme.textMuted}`}>
                        <span className="truncate">
                          {account?.name || 'Account'} · {formatDayGroupLabel(tx.created_at)}
                        </span>
                        {isSplit && (
                          <span className="inline-flex items-center gap-0.5 shrink-0">
                            <span>·</span>
                            <Handshake className="w-3 h-3 shrink-0" aria-hidden="true" />
                            <span>of {formatAmount(tx.amount)}</span>
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 pl-2">
                    <span className={`text-xs font-display font-bold tabular-nums ${theme.textPrimary}`}>
                      -{formatAmount(personalAmt, { signed: false })}
                    </span>
                    <ChevronRight className={`w-4 h-4 opacity-45 shrink-0 ${theme.textMuted}`} aria-hidden="true" />
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
