import React, { useMemo } from 'react';
import { ArrowLeftRight, Handshake } from 'lucide-react';
import { getContrastInkColor } from '../../constants';
import { playQuickChip } from '../../sounds';
import { AppIcon } from '../AppIcon';
import { EmptyState } from '../Controls';

export function SplitsSection({
  theme,
  isDark,
  analyticsData,
  activeCurrencyPendingOwed,
  activeCurrencyPersonSplits,
  focusedSankeyId,
  setFocusedSankeyId,
  formatAmount,
  scrollPaddingClass
}) {
  const subtleWellClass = theme.well;
  const hasActivity = analyticsData.filteredTx.length > 0;
  const recurring = analyticsData.recurringSummary || { items: [], count: 0, monthlyCommittedTotal: 0 };

  const sankey = analyticsData.cashFlowSankey;
  const safeSankey = sankey || { pool: 0, sources: [], targets: [], surplus: 0, deficit: 0 };
  const focusedSankeyNode = useMemo(() => {
    if (!focusedSankeyId || !sankey) return null;
    return (
      sankey.sources.find((s) => s.id === focusedSankeyId) ||
      sankey.targets.find((t) => t.id === focusedSankeyId) ||
      null
    );
  }, [focusedSankeyId, sankey]);

  const sankeyGeometry = useMemo(() => {
    if (!sankey?.pool || (!sankey.sources.length && !sankey.targets.length)) return null;
    const width = 160;
    const height = 210;
    const padY = 12;
    const usableH = height - padY * 2;
    const midX = width / 2;

    const layoutStack = (items) => {
      if (!items.length) return [];
      const minFrac = Math.min(0.08, 0.45 / items.length);
      const rawWeights = items.map((item) => Math.max(minFrac, item.amount / sankey.pool));
      const totalWeight = rawWeights.reduce((s, w) => s + w, 0) || 1;
      const gap = items.length > 1 ? 5 : 0;
      const netH = usableH - gap * (items.length - 1);
      let cursorY = padY;
      return items.map((item, idx) => {
        const h = Math.max(10, (rawWeights[idx] / totalWeight) * netH);
        const y0 = cursorY;
        const y1 = cursorY + h;
        cursorY = y1 + gap;
        return { ...item, y0, y1, ym: (y0 + y1) / 2, h };
      });
    };

    const leftNodes = layoutStack(sankey.sources);
    const rightNodes = layoutStack(sankey.targets);

    let hubLeftCursor = padY;
    const totalLeftH = leftNodes.reduce((s, n) => s + n.h, 0) || usableH;
    const leftRibbons = leftNodes.map((n) => {
      const hubH = (n.h / totalLeftH) * usableH;
      const hy0 = hubLeftCursor;
      const hy1 = hy0 + hubH;
      hubLeftCursor = hy1;
      const d = [
        `M 4,${n.y0.toFixed(1)}`,
        `C ${midX * 0.5},${n.y0.toFixed(1)} ${midX * 0.5},${hy0.toFixed(1)} ${midX - 4},${hy0.toFixed(1)}`,
        `L ${midX - 4},${hy1.toFixed(1)}`,
        `C ${midX * 0.5},${hy1.toFixed(1)} ${midX * 0.5},${n.y1.toFixed(1)} 4,${n.y1.toFixed(1)}`,
        'Z'
      ].join(' ');
      return { ...n, d };
    });

    let hubRightCursor = padY;
    const totalRightH = rightNodes.reduce((s, n) => s + n.h, 0) || usableH;
    const rightRibbons = rightNodes.map((n) => {
      const hubH = (n.h / totalRightH) * usableH;
      const hy0 = hubRightCursor;
      const hy1 = hy0 + hubH;
      hubRightCursor = hy1;
      const c1 = midX + (width - midX) * 0.5;
      const d = [
        `M ${midX + 4},${hy0.toFixed(1)}`,
        `C ${c1.toFixed(1)},${hy0.toFixed(1)} ${c1.toFixed(1)},${n.y0.toFixed(1)} ${width - 4},${n.y0.toFixed(1)}`,
        `L ${width - 4},${n.y1.toFixed(1)}`,
        `C ${c1.toFixed(1)},${n.y1.toFixed(1)} ${c1.toFixed(1)},${hy1.toFixed(1)} ${midX + 4},${hy1.toFixed(1)}`,
        'Z'
      ].join(' ');
      return { ...n, d };
    });

    return { width, height, padY, usableH, midX, leftRibbons, rightRibbons };
  }, [sankey]);

  const hasSplitLedgerActivity =
    activeCurrencyPendingOwed > 0 || analyticsData.owedCreatedInPeriod > 0 || analyticsData.totalSettledInPeriod > 0;
  const splitRecoveryPct =
    analyticsData.owedCreatedInPeriod > 0
      ? Math.min(100, Math.round((analyticsData.totalSettledInPeriod / analyticsData.owedCreatedInPeriod) * 100))
      : analyticsData.totalSettledInPeriod > 0 && activeCurrencyPendingOwed > 0
      ? Math.min(
          100,
          Math.round(
            (analyticsData.totalSettledInPeriod / (analyticsData.totalSettledInPeriod + activeCurrencyPendingOwed)) * 100
          )
        )
      : activeCurrencyPendingOwed > 0
      ? 0
      : 100;

  return (
    <div key="insights-cashflow" className={`flex-1 min-h-0 custom-scroll pt-0.5 space-y-3 animate-tab ${scrollPaddingClass}`}>
      {!hasActivity && recurring.count === 0 ? (
        <EmptyState
          theme={theme}
          icon="waves-horizontal"
          title={`No cash flow in ${analyticsData.windowLabel}`}
          subtitle="Log income, expenses, or transfers to see where your money flows and recurring subscriptions."
        />
      ) : (
        <div className="space-y-3 md:space-y-0 md:grid md:grid-cols-2 md:gap-4 md:items-start xl:grid-cols-12">
          {sankeyGeometry && (
            <div className={`p-4 rounded-3xl space-y-3 md:col-span-2 xl:col-span-12 ${theme.card}`}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h4 className={`text-xs font-display font-bold ${theme.textPrimary}`}>Cash Flow Stream</h4>
                  <p className={`text-[11px] font-semibold flex items-center gap-1.5 ${theme.textMuted}`}>
                    {focusedSankeyNode ? (
                      <>
                        <AppIcon icon={focusedSankeyNode.icon} className="w-3.5 h-3.5" />
                        <span>
                          {focusedSankeyNode.name}: {formatAmount(focusedSankeyNode.amount)} ({focusedSankeyNode.sharePct}% of pool)
                        </span>
                      </>
                    ) : (
                      `Total pool: ${formatAmount(safeSankey.pool)} · Tap any stream to highlight`
                    )}
                  </p>
                </div>
                {safeSankey.surplus > 0 ? (
                  <span className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-display font-bold border ${theme.badgeBorder} ${theme.incomeBadge}`}>
                    Net Saved +{formatAmount(safeSankey.surplus, { signed: false })}
                  </span>
                ) : safeSankey.deficit > 0 ? (
                  <span className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-display font-bold border ${theme.badgeBorder} ${theme.transferBadge}`}>
                    Reserve Draw {formatAmount(safeSankey.deficit)}
                  </span>
                ) : null}
              </div>

              <div className="grid grid-cols-12 items-stretch gap-1.5 sm:gap-2 min-h-[210px]">
                <div className="col-span-4 flex flex-col justify-between py-1 gap-1.5 min-w-0">
                  {safeSankey.sources.map((src) => {
                    const isFocused = focusedSankeyId === src.id;
                    return (
                      <button
                        key={src.id}
                        type="button"
                        onClick={() => {
                          playQuickChip();
                          setFocusedSankeyId((prev) => (prev === src.id ? null : src.id));
                        }}
                        className={`px-2 py-1.5 rounded-xl text-left border transition-all min-w-0 tactile-press ${
                          isFocused
                            ? `${theme.cardElevated} ${theme.cardSelectedBorder}`
                            : `${subtleWellClass} border-transparent`
                        }`}
                      >
                        <div className="flex items-center gap-1 min-w-0">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: src.color }}
                            aria-hidden="true"
                          />
                          <span className={`inline-flex items-center gap-1 text-[10.5px] font-display font-bold truncate ${theme.textPrimary}`}>
                            <AppIcon icon={src.icon} className="w-3 h-3" />
                            <span className="truncate">{src.name}</span>
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[10px] font-semibold tabular-nums mt-0.5">
                          <span className={theme.textSecondary}>{formatAmount(src.amount)}</span>
                          <span className={theme.textMuted}>{src.sharePct}%</span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="col-span-4 flex items-center justify-center min-w-0">
                  <svg
                    viewBox={`0 0 ${sankeyGeometry.width} ${sankeyGeometry.height}`}
                    preserveAspectRatio="none"
                    className="w-full h-full min-h-[210px]"
                    role="img"
                    aria-label="Income to category and savings cash flow diagram"
                  >
                    {sankeyGeometry.leftRibbons.map((ribbon) => {
                      const dim = focusedSankeyId && focusedSankeyId !== ribbon.id;
                      return (
                        <path
                          key={ribbon.id}
                          d={ribbon.d}
                          fill={ribbon.color}
                          fillOpacity={dim ? 0.16 : focusedSankeyId === ribbon.id ? 0.85 : 0.52}
                          role="button"
                          tabIndex={0}
                          aria-label={`Highlight ${ribbon.name} (${formatAmount(ribbon.amount)}, ${ribbon.sharePct}% of pool)`}
                          className="transition-opacity duration-200 cursor-pointer focus:outline-none"
                          onClick={() => {
                            playQuickChip();
                            setFocusedSankeyId((prev) => (prev === ribbon.id ? null : ribbon.id));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              playQuickChip();
                              setFocusedSankeyId((prev) => (prev === ribbon.id ? null : ribbon.id));
                            }
                          }}
                        />
                      );
                    })}

                    {sankeyGeometry.rightRibbons.map((ribbon) => {
                      const dim = focusedSankeyId && focusedSankeyId !== ribbon.id;
                      return (
                        <path
                          key={ribbon.id}
                          d={ribbon.d}
                          fill={ribbon.color}
                          fillOpacity={dim ? 0.16 : focusedSankeyId === ribbon.id ? 0.88 : 0.55}
                          role="button"
                          tabIndex={0}
                          aria-label={`Highlight ${ribbon.name} (${formatAmount(ribbon.amount)}, ${ribbon.sharePct}% of pool)`}
                          className="transition-opacity duration-200 cursor-pointer focus:outline-none"
                          onClick={() => {
                            playQuickChip();
                            setFocusedSankeyId((prev) => (prev === ribbon.id ? null : ribbon.id));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              playQuickChip();
                              setFocusedSankeyId((prev) => (prev === ribbon.id ? null : ribbon.id));
                            }
                          }}
                        />
                      );
                    })}

                    <rect
                      x={sankeyGeometry.midX - 5}
                      y={sankeyGeometry.padY}
                      width="10"
                      height={sankeyGeometry.usableH}
                      rx="5"
                      fill={theme.accentHex}
                      stroke={theme.outlineHex}
                      strokeWidth="1.5"
                    />
                  </svg>
                </div>

                <div className="col-span-4 flex flex-col justify-between py-1 gap-1.5 min-w-0">
                  {safeSankey.targets.map((tgt) => {
                    const isFocused = focusedSankeyId === tgt.id;
                    return (
                      <button
                        key={tgt.id}
                        type="button"
                        onClick={() => {
                          playQuickChip();
                          setFocusedSankeyId((prev) => (prev === tgt.id ? null : tgt.id));
                        }}
                        className={`px-2 py-1.5 rounded-xl text-left border transition-all min-w-0 tactile-press ${
                          isFocused
                            ? `${theme.cardElevated} ${theme.cardSelectedBorder}`
                            : `${subtleWellClass} border-transparent`
                        }`}
                      >
                        <div className="flex items-center gap-1 min-w-0">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: tgt.color }}
                            aria-hidden="true"
                          />
                          <span className={`inline-flex items-center gap-1 text-[10.5px] font-display font-bold truncate ${tgt.isSavings ? theme.incomeText : theme.textPrimary}`}>
                            <AppIcon icon={tgt.icon} className="w-3 h-3" />
                            <span className="truncate">{tgt.name}</span>
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[10px] font-semibold tabular-nums mt-0.5">
                          <span className={tgt.isSavings ? theme.incomeText : theme.textSecondary}>
                            {formatAmount(tgt.amount)}
                          </span>
                          <span className={theme.textMuted}>{tgt.sharePct}%</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Recurring & Subscriptions */}
          <div className={`p-4 rounded-3xl space-y-2.5 xl:col-span-6 ${theme.card}`}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h4 className={`text-xs font-display font-bold ${theme.textPrimary}`}>Recurring &amp; Subscriptions</h4>
                <p className={`text-[11px] font-semibold ${theme.textMuted}`}>
                  Detected repeating payments
                </p>
              </div>
              {recurring.count > 0 && (
                <span className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-display font-bold tabular-nums border ${theme.badgeBorder} ${theme.accentBadge}`}>
                  ~{formatAmount(recurring.monthlyCommittedTotal)}/mo
                </span>
              )}
            </div>

            {recurring.count === 0 ? (
              <div className={`p-3.5 rounded-2xl text-center space-y-1 ${subtleWellClass}`}>
                <p className={`text-xs font-display font-bold ${theme.textPrimary}`}>No recurring bills spotted yet</p>
                <p className={`text-[11px] font-medium leading-relaxed ${theme.textMuted}`}>
                  Repeat payments logged with consistent notes (like Spotify, Rent, Gym) across 2+ cycles appear here automatically.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {recurring.items.map((item) => (
                  <div
                    key={item.key}
                    className={`p-2.5 rounded-2xl flex items-center justify-between gap-2 min-w-0 ${subtleWellClass}`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-8 h-8 rounded-2xl flex items-center justify-center shrink-0 ${theme.iconBadge}`}
                        style={{
                          backgroundColor: item.color || theme.accentHex,
                          color: getContrastInkColor(item.color || theme.accentHex, isDark)
                        }}
                      >
                        <AppIcon icon={item.icon} fallback="repeat" className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <p className={`text-xs font-display font-bold truncate ${theme.textPrimary}`}>{item.name}</p>
                        <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-semibold mt-0.5">
                          <span className={`px-1.5 py-0.5 rounded-full ${theme.infoSoft}`}>
                            {item.cadence} · {item.occurrences}×
                          </span>
                          <span className={theme.textMuted}>
                            Next ~{item.nextDateLabel}
                            {item.daysUntil >= 0 && item.daysUntil <= 7 ? ` (in ${item.daysUntil}d)` : ''}
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0 tabular-nums">
                      <p className={`text-xs font-display font-bold ${theme.textPrimary}`}>
                        {formatAmount(item.lastAmount)}
                      </p>
                      {item.cadence !== 'Monthly' && (
                        <p className={`text-[10px] font-semibold ${theme.textMuted}`}>
                          ~{formatAmount(item.monthlyEquivalent)}/mo
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Account Cashflow, Income Sources & Splits */}
          <div className="space-y-3 xl:col-span-6">
            {analyticsData.walletCashflow?.length > 0 && (
              <div className={`p-4 rounded-3xl space-y-2.5 ${theme.card}`}>
                <div className="flex items-center justify-between">
                  <h4 className={`text-xs font-display font-bold ${theme.textPrimary}`}>Account Cashflow</h4>
                  <span className={`text-[11px] font-semibold ${theme.textMuted}`}>Inflow vs Outflow</span>
                </div>
                <div className="space-y-2.5">
                  {analyticsData.walletCashflow.map((account) => (
                    <div key={account.id} className={`p-2.5 rounded-2xl space-y-1.5 ${subtleWellClass}`}>
                      <div className="flex items-center justify-between text-xs tabular-nums gap-2">
                        <span className={`inline-flex items-center gap-1.5 min-w-0 font-display font-bold truncate ${theme.textPrimary}`}>
                          <AppIcon icon={account.icon} fallback="credit-card" className="w-3.5 h-3.5" />
                          <span className="truncate">{account.name}</span>
                        </span>
                        <span
                          className={`font-display font-bold shrink-0 ${
                            account.net >= 0 ? theme.incomeText : theme.expenseText
                          }`}
                        >
                          {account.net >= 0 ? '+' : '-'}
                          {formatAmount(Math.abs(account.net))}
                        </span>
                      </div>
                      <div className={`w-full h-2 rounded-full overflow-hidden ${theme.trackBg}`}>
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.max(4, account.expenseSharePct)}%`, backgroundColor: account.color }}
                        />
                      </div>
                      <div className={`flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px] font-semibold tabular-nums ${theme.textMuted}`}>
                        <span className={theme.incomeText}>In +{formatAmount(account.inflow, { signed: false })}</span>
                        <span className={theme.expenseText}>Out -{formatAmount(account.outflow, { signed: false })}</span>
                        {account.transferNet !== 0 && (
                          <span className={`inline-flex items-center gap-0.5 ${theme.transferText}`}>
                            <ArrowLeftRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                            <span>
                              {account.transferNet > 0 ? '+' : '-'}
                              {formatAmount(Math.abs(account.transferNet), { signed: false })}
                            </span>
                          </span>
                        )}
                        <span>{account.expenseSharePct}% share</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(analyticsData.incomeBreakdown?.length > 0 || hasSplitLedgerActivity || analyticsData.transferVolume > 0) && (
              <div className={`p-4 rounded-3xl space-y-3 ${theme.card}`}>
                {analyticsData.incomeBreakdown?.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h4 className={`text-xs font-display font-bold ${theme.textPrimary}`}>Income Sources</h4>
                      <span className={`text-xs font-display font-bold tabular-nums ${theme.incomeText}`}>
                        +{formatAmount(analyticsData.totalIncome, { signed: false })}
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {analyticsData.incomeBreakdown.map((inc) => (
                        <div key={inc.id} className="flex items-center justify-between gap-2 text-xs tabular-nums">
                          <span className={`inline-flex items-center gap-1.5 min-w-0 font-display font-bold truncate ${theme.textPrimary}`}>
                            <AppIcon icon={inc.icon} fallback="wallet" className="w-3.5 h-3.5" />
                            <span className="truncate">{inc.name}</span>
                          </span>
                          <span className={`shrink-0 font-display font-bold ${theme.incomeText}`}>
                            +{formatAmount(inc.amount, { signed: false })} ({inc.pct}%)
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {hasSplitLedgerActivity && (
                  <div className={`${analyticsData.incomeBreakdown?.length > 0 ? `pt-2.5 border-t border-dashed ${theme.divider}` : ''} space-y-1.5`}>
                    <div className="flex items-center justify-between text-xs">
                      <h4 className={`inline-flex items-center gap-1.5 text-xs font-display font-bold ${theme.textPrimary}`}>
                        <Handshake className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Split Recovery</span>
                      </h4>
                      <span className={`font-display font-bold tabular-nums ${theme.transferText}`}>
                        {splitRecoveryPct}% recovered
                      </span>
                    </div>
                    <div className={`w-full h-2.5 rounded-full overflow-hidden p-0.5 ${theme.trackBg}`}>
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${theme.incomeBar}`}
                        style={{ width: `${Math.max(4, splitRecoveryPct)}%` }}
                      />
                    </div>
                    <div className={`flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10.5px] font-semibold tabular-nums ${theme.textMuted}`}>
                      <span>Created: {formatAmount(analyticsData.owedCreatedInPeriod)}</span>
                      <span className={theme.incomeText}>Settled: +{formatAmount(analyticsData.totalSettledInPeriod, { signed: false })}</span>
                      <span className={theme.transferText}>Pending: {formatAmount(activeCurrencyPendingOwed)}</span>
                    </div>
                    {activeCurrencyPersonSplits.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {activeCurrencyPersonSplits.slice(0, 6).map((person) => (
                          <span
                            key={person.key}
                            className={`px-2 py-0.5 rounded-full text-[10px] font-display font-bold tabular-nums border ${theme.transferBadge} ${theme.badgeBorder}`}
                          >
                            {person.name} · {formatAmount(person.activePending)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {analyticsData.transferVolume > 0 && (
                  <div className={`pt-2 border-t border-dashed flex items-center justify-between gap-2 text-[11px] font-semibold ${theme.divider}`}>
                    <span className={theme.textMuted}>Internal Transfers ({analyticsData.transferCount})</span>
                    <span className={`inline-flex items-center gap-1 font-display font-bold tabular-nums ${theme.transferText}`}>
                      <ArrowLeftRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span>{formatAmount(analyticsData.transferVolume)}</span>
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
