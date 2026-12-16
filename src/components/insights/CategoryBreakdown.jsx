import React, { useMemo } from 'react';
import { TrendingDown, TrendingUp } from 'lucide-react';
import { getContrastInkColor } from '../../constants';
import { getPersonalExpenseAmount } from '../../analytics';
import { playQuickChip } from '../../sounds';
import { AppIcon } from '../AppIcon';

function computeNormalizedDonutSlices(breakdown, circumference) {
  const count = breakdown.length;
  if (count === 0) return [];
  if (count === 1) {
    return [{ ...breakdown[0], strokeLength: circumference, dashOffset: 0 }];
  }

  const gap = 3.5;
  const availableArc = Math.max(count * 4, circumference - count * gap);
  const minArc = Math.min(4.5, availableArc / count);
  const rawArcs = breakdown.map((item) => Math.max(minArc, item.exactShare * availableArc));
  const rawTotal = rawArcs.reduce((sum, len) => sum + len, 0);
  const scale = rawTotal > 0 ? availableArc / rawTotal : 1;

  let cumulativeOffset = 0;
  return breakdown.map((item, index) => {
    const strokeLength = rawArcs[index] * scale;
    const slice = { ...item, strokeLength, dashOffset: -cumulativeOffset };
    cumulativeOffset += strokeLength + gap;
    return slice;
  });
}

export function CategoryBreakdown({
  theme,
  isDark,
  categoryBreakdown,
  selectedDonutCatId,
  setSelectedDonutCatId,
  activeCurrency,
  homeCurrencyCode,
  resolveTxCategory,
  onOpenEditTransaction,
  formatAmount
}) {
  const subtleWellClass = theme.well;
  const activeCategory =
    categoryBreakdown.find((c) => c.id === selectedDonutCatId) || categoryBreakdown[0] || null;

  const donutRadius = 52;
  const donutCircumference = 2 * Math.PI * donutRadius;
  const donutSlices = useMemo(
    () => computeNormalizedDonutSlices(categoryBreakdown, donutCircumference),
    [categoryBreakdown, donutCircumference]
  );

  if (categoryBreakdown.length === 0) return null;

  return (
    <div className={`p-4 rounded-3xl space-y-3.5 xl:col-span-6 ${theme.card}`}>
      <div className="flex items-center justify-between">
        <h4 className={`text-xs font-display font-bold ${theme.textPrimary}`}>Where It Went</h4>
        <span className={`text-[11px] font-semibold ${theme.textMuted}`}>Tap bar or ring to inspect</span>
      </div>

      {/* Multi-Color Segmented Allocation Bar */}
      <div className={`w-full h-3.5 rounded-full overflow-hidden flex p-0.5 gap-0.5 ${theme.trackBg}`}>
        {categoryBreakdown.map((item) => {
          const isFocused = activeCategory?.id === item.id;
          return (
            <button
              key={`seg-${item.id}`}
              type="button"
              aria-label={`Inspect ${item.name} (${item.pct}%)`}
              onClick={() => {
                playQuickChip();
                setSelectedDonutCatId(item.id);
              }}
              style={{
                flexGrow: Math.max(0.02, item.exactShare || item.amount || 1),
                flexBasis: 0,
                minWidth: '8px',
                backgroundColor: item.color,
                opacity: isFocused || !activeCategory ? 1 : 0.48
              }}
              className="h-full rounded-full transition-opacity cursor-pointer"
            />
          );
        })}
      </div>

      {/* Interactive Donut + Active Category Detail */}
      <div className="flex items-center gap-4 py-1">
        <div className="relative w-32 h-32 shrink-0 flex items-center justify-center">
          <svg className="w-32 h-32 -rotate-90" viewBox="0 0 128 128" aria-label="Spending by category chart">
            <circle cx="64" cy="64" r={donutRadius} fill="none" stroke={theme.wellHex} strokeWidth="17" />
            {donutSlices.map((item) => {
              const isFocused = activeCategory?.id === item.id;
              return (
                <circle
                  key={item.id}
                  cx="64"
                  cy="64"
                  r={donutRadius}
                  fill="none"
                  stroke={item.color}
                  strokeWidth={isFocused ? '20' : '13.5'}
                  strokeOpacity={isFocused || !activeCategory ? 1 : 0.45}
                  strokeDasharray={`${item.strokeLength} ${donutCircumference}`}
                  strokeDashoffset={item.dashOffset}
                  strokeLinecap={donutSlices.length > 1 ? 'butt' : 'round'}
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect ${item.name} (${item.pct}%)`}
                  className="transition-all duration-300 cursor-pointer focus:outline-none"
                  onClick={() => {
                    playQuickChip();
                    setSelectedDonutCatId(item.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      playQuickChip();
                      setSelectedDonutCatId(item.id);
                    }
                  }}
                />
              );
            })}
          </svg>
          {activeCategory && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-2">
              <AppIcon icon={activeCategory.icon} className={`w-5 h-5 ${theme.textPrimary}`} />
              <span className={`text-xs font-display font-bold tabular-nums mt-0.5 ${theme.textPrimary}`}>
                {activeCategory.pct}%
              </span>
            </div>
          )}
        </div>

        {activeCategory && (
          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="flex items-center gap-1.5">
              <span
                className={`w-3 h-3 rounded-full border shrink-0 ${theme.badgeBorder}`}
                style={{ backgroundColor: activeCategory.color }}
              />
              <p className={`text-xs font-display font-bold truncate ${theme.textPrimary}`}>{activeCategory.name}</p>
            </div>
            <div className="flex items-baseline gap-2 flex-wrap">
              <p className={`text-xl font-display font-bold tabular-nums leading-tight ${theme.textAccent}`}>
                {formatAmount(activeCategory.amount)}
              </p>
              {activeCategory.deltaPct !== null && (
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded-full font-display font-bold inline-flex items-center gap-0.5 tabular-nums ${
                    activeCategory.deltaPct <= 0 ? theme.incomeSoft : theme.expenseSoft
                  }`}
                >
                  {activeCategory.deltaPct === 0 ? (
                    '• 0%'
                  ) : (
                    <>
                      {activeCategory.deltaPct > 0 ? (
                        <TrendingUp className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <TrendingDown className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                      )}
                      <span>{activeCategory.deltaPct > 0 ? `+${activeCategory.deltaPct}` : activeCategory.deltaPct}%</span>
                    </>
                  )}
                </span>
              )}
            </div>
            <div className={`text-[11px] font-semibold space-y-0.5 ${theme.textSecondary}`}>
              <p>
                {activeCategory.count} {activeCategory.count === 1 ? 'entry' : 'entries'} · Avg{' '}
                {formatAmount(activeCategory.avgTicket)}
              </p>
              {activeCategory.prevAmount > 0 && (
                <p className={theme.textMuted}>Prev period: {formatAmount(activeCategory.prevAmount)}</p>
              )}
              {activeCategory.budget > 0 && activeCurrency === homeCurrencyCode && (
                <span
                  className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10.5px] font-display font-bold ${
                    activeCategory.budgetPct > 100 ? theme.expenseSoft : theme.transferSoft
                  }`}
                >
                  Limit: {formatAmount(activeCategory.budget)} ({activeCategory.budgetPct}%)
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Top Items in Selected Category */}
      {activeCategory?.topItems?.length > 0 && (
        <div className={`p-2.5 rounded-2xl space-y-1.5 ${subtleWellClass}`}>
          <p className={`text-[10px] font-display font-bold uppercase tracking-wider px-0.5 ${theme.textMuted}`}>
            Top in {activeCategory.name}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {activeCategory.topItems.map((tx) => {
              const { cleanNote } = resolveTxCategory(tx);
              return (
                <button
                  key={tx.id}
                  type="button"
                  onClick={() => onOpenEditTransaction(tx)}
                  className={`px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[11px] text-left tactile-press ${theme.listRow}`}
                >
                  <span className={`font-semibold truncate ${theme.textPrimary}`}>
                    {cleanNote || activeCategory.name}
                  </span>
                  <span className={`font-display font-bold tabular-nums shrink-0 ${theme.textSecondary}`}>
                    {formatAmount(getPersonalExpenseAmount(tx))}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Share-Indexed Category List */}
      <div className="space-y-2 pt-1">
        {categoryBreakdown.map((item) => {
          const isFocused = activeCategory?.id === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={isFocused}
              onClick={() => {
                playQuickChip();
                setSelectedDonutCatId(item.id);
              }}
              className={`w-full p-2.5 rounded-2xl space-y-1.5 text-left text-xs transition-all tactile-press ${
                isFocused ? `${theme.cardElevated} ${theme.cardSelectedBorder}` : theme.listRow
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-7 h-7 rounded-2xl flex items-center justify-center shrink-0 ${theme.iconBadge}`}
                    style={{ backgroundColor: item.color, color: getContrastInkColor(item.color, isDark) }}
                  >
                    <AppIcon icon={item.icon} className="w-3.5 h-3.5" />
                  </span>
                  <span className={`font-display font-bold truncate ${theme.textPrimary}`}>{item.name}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                  {item.deltaPct !== null && (
                    <span
                      className={`text-[10px] font-display font-bold ${
                        item.deltaPct <= 0 ? theme.incomeText : theme.expenseText
                      }`}
                    >
                      {item.deltaPct > 0 ? `+${item.deltaPct}%` : `${item.deltaPct}%`}
                    </span>
                  )}
                  <span className={`font-display font-bold ${theme.textPrimary}`}>{formatAmount(item.amount)}</span>
                  <span
                    className={`text-[10.5px] px-2 py-0.5 rounded-full border font-display font-bold ${theme.badgeBorder}`}
                    style={{ backgroundColor: item.color, color: getContrastInkColor(item.color, isDark) }}
                  >
                    {item.pct}%
                  </span>
                </div>
              </div>
              <div className={`w-full h-1.5 rounded-full overflow-hidden ${theme.trackBg}`}>
                <div
                  className="h-full rounded-full transition-all duration-500 spring-ease"
                  style={{ width: `${Math.max(4, item.pct)}%`, backgroundColor: item.color }}
                />
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
