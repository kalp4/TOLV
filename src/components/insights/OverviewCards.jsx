import React, { useMemo, useState } from 'react';
import { ArrowRight, Handshake, TrendingDown, TrendingUp } from 'lucide-react';
import { playQuickChip } from '../../sounds';
import { AppIcon } from '../AppIcon';
import { EmptyState, SegmentedControl } from '../Controls';

const TREND_MODE_OPTIONS = [
  { id: 'dual', label: 'In vs Out' },
  { id: 'spend', label: 'Spend' }
];

function buildSmoothSvgPaths(coords, baselineY, minY, maxY) {
  if (!coords || coords.length === 0) return { linePath: '', areaPath: '' };
  if (coords.length === 1) {
    const p = coords[0];
    return {
      linePath: `M ${p.x.toFixed(1)},${p.y.toFixed(1)}`,
      areaPath: `M ${p.x.toFixed(1)},${baselineY.toFixed(1)} L ${p.x.toFixed(1)},${p.y.toFixed(1)} L ${p.x.toFixed(1)},${baselineY.toFixed(1)} Z`
    };
  }

  const clampY = (y) => Math.max(minY, Math.min(maxY, y));
  let linePath = `M ${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`;

  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[Math.max(0, i - 1)];
    const p1 = coords[i];
    const p2 = coords[i + 1];
    const p3 = coords[Math.min(coords.length - 1, i + 2)];

    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = clampY(p2.y - (p3.y - p1.y) / 6);

    linePath += ` C ${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }

  const first = coords[0];
  const last = coords[coords.length - 1];
  const areaPath = `${linePath} L ${last.x.toFixed(1)},${baselineY.toFixed(1)} L ${first.x.toFixed(1)},${baselineY.toFixed(1)} Z`;
  return { linePath, areaPath };
}

export function OverviewCards({
  theme,
  analyticsRange,
  analyticsData,
  activeCurrencyPendingOwed,
  selectedBarIdx,
  setSelectedBarIdx,
  selectedBalanceIdx,
  setSelectedBalanceIdx,
  setSelectedDonutCatId,
  setActiveSection,
  formatAmount,
  formatCompactNumber,
  scrollPaddingClass
}) {
  const [trendMode, setTrendMode] = useState('dual');
  const subtleWellClass = theme.well;
  const hasActivity = analyticsData.filteredTx.length > 0;

  const trajectory = analyticsData.balanceTrajectory;
  const balanceGeometry = useMemo(() => {
    const pts = trajectory?.points || [];
    if (pts.length < 2) return null;
    const width = 320;
    const height = 104;
    const padX = 10;
    const padTop = 14;
    const padBottom = 14;
    const rawMin = trajectory.minBalance;
    const rawMax = trajectory.maxBalance;
    const span = Math.max(1, rawMax - rawMin);
    const minVal = rawMin - span * 0.12;
    const maxVal = rawMax + span * 0.12;
    const range = Math.max(1, maxVal - minVal);

    const toX = (i) => padX + (i / Math.max(1, pts.length - 1)) * (width - padX * 2);
    const toY = (val) => height - padBottom - ((val - minVal) / range) * (height - padTop - padBottom);

    const coords = pts.map((pt, i) => ({ x: toX(i), y: toY(pt.balance), pt }));
    const { linePath, areaPath } = buildSmoothSvgPaths(coords, height - padBottom, padTop, height - padBottom);
    const startRefY = toY(trajectory.startBalance);

    return { width, height, padX, padTop, padBottom, coords, linePath, areaPath, startRefY };
  }, [trajectory]);

  const safeTrajectory = trajectory || {
    points: [],
    startBalance: analyticsData.totalLiquidBalance || 0,
    endBalance: analyticsData.totalLiquidBalance || 0,
    change: 0,
    changePct: null,
    minBalance: 0,
    maxBalance: 0
  };
  const balancePts = safeTrajectory.points || [];
  const activeBalanceIdx =
    selectedBalanceIdx === null || selectedBalanceIdx >= balancePts.length
      ? Math.max(0, balancePts.length - 1)
      : Math.max(0, selectedBalanceIdx);
  const selectedBalancePt = balancePts[activeBalanceIdx] || null;

  const dualBars = analyticsData.dualTrendBars || [];
  const barCount = dualBars.length;
  const activeBarIdx =
    selectedBarIdx === null || selectedBarIdx >= barCount ? Math.max(0, barCount - 1) : Math.max(0, selectedBarIdx);
  const selectedDualBar = dualBars[activeBarIdx] || dualBars[barCount - 1] || null;
  const maxTrendBarScale =
    trendMode === 'dual'
      ? Math.max(1, analyticsData.maxDualTrendVal || analyticsData.maxTrendSpend || 1)
      : Math.max(1, analyticsData.maxTrendSpend || 1);

  const totalFlowVolume = analyticsData.totalIncome + analyticsData.totalExpense;
  const incomeFlowWidthPct =
    totalFlowVolume > 0 && analyticsData.totalIncome > 0
      ? Math.min(92, Math.max(8, Math.round((analyticsData.totalIncome / totalFlowVolume) * 100)))
      : 0;
  const expenseFlowWidthPct =
    totalFlowVolume > 0 && analyticsData.totalExpense > 0
      ? analyticsData.totalIncome > 0
        ? Math.max(8, 100 - incomeFlowWidthPct)
        : 100
      : 0;

  const movers = analyticsData.categoryMovers || { surges: [], drops: [] };
  const hasMovers = movers.surges.length > 0 || movers.drops.length > 0;

  return (
    <div key="insights-overview" className={`flex-1 min-h-0 custom-scroll pt-0.5 space-y-3 animate-tab ${scrollPaddingClass}`}>
      {!hasActivity ? (
        <EmptyState
          theme={theme}
          icon="chart-column"
          title={`No activity in ${analyticsData.windowLabel}`}
          subtitle="Log an expense or income from the Keypad, or switch to a wider timeframe."
        />
      ) : (
        <div className="space-y-3 md:space-y-0 md:grid md:grid-cols-2 md:gap-4 md:items-stretch xl:grid-cols-12">
          {/* Executive Flow Summary Card */}
          <div className={`p-4 rounded-3xl space-y-3 md:flex md:flex-col md:justify-between xl:col-span-5 ${theme.heroCard}`}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-display font-bold uppercase tracking-wider ${subtleWellClass} ${theme.textSecondary}`}>
                {analyticsRange === 'all' && typeof analyticsData.dataSpanDays === 'number'
                  ? `${analyticsData.windowLabel} · ${analyticsData.dataSpanDays.toLocaleString('en-US')} ${
                      analyticsData.dataSpanDays === 1 ? 'Day' : 'Days'
                    }`
                  : analyticsData.windowLabel}
              </span>
              <div className="flex items-center gap-1.5 flex-wrap">
                {analyticsData.currentMonthSafeDaily !== null && (
                  <span className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-display font-bold tabular-nums border ${theme.badgeBorder} ${theme.accentBadge}`}>
                    Safe {formatAmount(analyticsData.currentMonthSafeDaily)}/d
                  </span>
                )}
                {analyticsData.expenseDeltaPct !== null && (
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-display font-bold inline-flex items-center gap-1 border ${theme.badgeBorder} ${
                      analyticsData.expenseDeltaPct <= 0 ? theme.incomeBadge : theme.expenseBadge
                    }`}
                  >
                    {analyticsData.expenseDeltaPct === 0 ? (
                      '• 0% vs prev'
                    ) : (
                      <>
                        {analyticsData.expenseDeltaPct > 0 ? (
                          <TrendingUp className="w-3 h-3 shrink-0" aria-hidden="true" />
                        ) : (
                          <TrendingDown className="w-3 h-3 shrink-0" aria-hidden="true" />
                        )}
                        <span>
                          {analyticsData.expenseDeltaPct > 0 ? `+${analyticsData.expenseDeltaPct}` : analyticsData.expenseDeltaPct}% vs prev
                        </span>
                      </>
                    )}
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-end justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <p className={`text-[10.5px] font-display font-bold uppercase tracking-wider ${theme.textMuted}`}>
                    Total Spent
                  </p>
                  {analyticsData.owedCreatedInPeriod > 0 && (
                    <span className={`text-[10px] font-semibold ${theme.textMuted}`}>· my share</span>
                  )}
                  {activeCurrencyPendingOwed > 0 && (
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded-full font-display font-bold inline-flex items-center gap-1 tabular-nums border ${theme.transferBadge} ${theme.badgeBorder}`}
                    >
                      <Handshake className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span>{formatAmount(activeCurrencyPendingOwed)} owed</span>
                    </span>
                  )}
                </div>
                <p className={`text-[30px] leading-tight font-display font-bold tabular-nums truncate ${theme.textPrimary}`}>
                  {formatAmount(analyticsData.totalExpense)}
                </p>
              </div>
              <div className={`px-3 py-1.5 rounded-2xl text-right shrink-0 ${subtleWellClass}`}>
                <p className={`text-[10px] font-display font-bold uppercase ${theme.textMuted}`}>Daily Avg</p>
                <p className={`text-xs font-display font-bold tabular-nums ${theme.textAccent}`}>
                  {formatAmount(analyticsData.dailyAvgExpense)}/d
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className={`p-2.5 rounded-2xl min-w-0 ${subtleWellClass}`}>
                <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-0.5">
                  <span className={`text-[10.5px] font-display font-bold uppercase ${theme.textMuted}`}>Income</span>
                  {analyticsData.savingsRate !== null && (
                    <span
                      className={`text-[10px] font-display font-bold ${
                        analyticsData.savingsRate >= 0 ? theme.incomeText : theme.expenseText
                      }`}
                    >
                      {analyticsData.savingsRate >= 0 ? `${analyticsData.savingsRate}% saved` : 'Over'}
                    </span>
                  )}
                </div>
                <p className={`text-sm font-display font-bold tabular-nums mt-0.5 truncate ${theme.incomeText}`}>
                  +{formatAmount(analyticsData.totalIncome, { signed: false })}
                </p>
              </div>

              <div className={`p-2.5 rounded-2xl min-w-0 ${subtleWellClass}`}>
                <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-0.5">
                  <span className={`text-[10.5px] font-display font-bold uppercase ${theme.textMuted}`}>Net Flow</span>
                  {analyticsRange === 'month' && (
                    <span className={`text-[10px] font-semibold ${theme.textMuted}`}>
                      Est {formatCompactNumber(analyticsData.projectedMonthSpend)}
                    </span>
                  )}
                </div>
                <p
                  className={`text-sm font-display font-bold tabular-nums mt-0.5 truncate ${
                    analyticsData.netFlow >= 0 ? theme.incomeText : theme.expenseText
                  }`}
                >
                  {analyticsData.netFlow >= 0 ? '+' : '-'}
                  {formatAmount(Math.abs(analyticsData.netFlow), { signed: false })}
                </p>
              </div>
            </div>

            <div className={`w-full h-3 rounded-full overflow-hidden flex p-0.5 gap-0.5 ${theme.trackBg}`}>
              {incomeFlowWidthPct > 0 && (
                <div
                  className={`h-full transition-all duration-500 ${theme.incomeBar} ${
                    expenseFlowWidthPct > 0 ? 'rounded-l-full' : 'rounded-full'
                  }`}
                  style={{ width: `${incomeFlowWidthPct}%` }}
                />
              )}
              {expenseFlowWidthPct > 0 && (
                <div
                  className={`h-full transition-all duration-500 ${theme.expenseBar} ${
                    incomeFlowWidthPct > 0 ? 'rounded-r-full' : 'rounded-full'
                  }`}
                  style={{ width: `${expenseFlowWidthPct}%` }}
                />
              )}
            </div>
          </div>

          {/* Liquid Balance Trajectory Card */}
          <div className={`p-4 rounded-3xl space-y-2.5 md:flex md:flex-col md:justify-between xl:col-span-7 ${theme.card}`}>
            <div className="flex items-start justify-between gap-2 flex-wrap">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h4 className={`text-xs font-display font-bold ${theme.textPrimary}`}>Balance Trajectory</h4>
                  {safeTrajectory.changePct !== null && (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-display font-bold inline-flex items-center gap-1 tabular-nums border ${theme.badgeBorder} ${
                        safeTrajectory.change >= 0 ? theme.incomeBadge : theme.expenseBadge
                      }`}
                    >
                      {safeTrajectory.change >= 0 ? (
                        <TrendingUp className="w-3 h-3 shrink-0" aria-hidden="true" />
                      ) : (
                        <TrendingDown className="w-3 h-3 shrink-0" aria-hidden="true" />
                      )}
                      <span>
                        {safeTrajectory.change >= 0 ? '+' : ''}
                        {safeTrajectory.changePct}%
                      </span>
                    </span>
                  )}
                </div>
                <p className={`text-[11px] font-semibold mt-0.5 tabular-nums ${theme.textSecondary}`}>
                  {selectedBalancePt ? (
                    <>
                      {selectedBalancePt.fullLabel}:{' '}
                      <strong className={`font-display ${theme.textAccent}`}>
                        {formatAmount(selectedBalancePt.balance)}
                      </strong>
                      {selectedBalancePt.deltaFromStart !== 0 && (
                        <span className={selectedBalancePt.deltaFromStart > 0 ? theme.incomeText : theme.expenseText}>
                          {' '}
                          ({selectedBalancePt.deltaFromStart > 0 ? '+' : '-'}
                          {formatAmount(Math.abs(selectedBalancePt.deltaFromStart), { signed: false })})
                        </span>
                      )}
                    </>
                  ) : (
                    <>Now: {formatAmount(safeTrajectory.endBalance)}</>
                  )}
                </p>
              </div>
              <div className={`px-2.5 py-1 rounded-2xl text-right shrink-0 ${subtleWellClass}`}>
                <p className={`text-[9.5px] font-display font-bold uppercase ${theme.textMuted}`}>Change</p>
                <p
                  className={`text-xs font-display font-bold tabular-nums ${
                    safeTrajectory.change >= 0 ? theme.incomeText : theme.expenseText
                  }`}
                >
                  {safeTrajectory.change >= 0 ? '+' : '-'}
                  {formatAmount(Math.abs(safeTrajectory.change), { signed: false })}
                </p>
              </div>
            </div>

            {balanceGeometry ? (
              <>
                <svg
                  viewBox={`0 0 ${balanceGeometry.width} ${balanceGeometry.height}`}
                  className="w-full h-28 overflow-visible"
                  role="img"
                  aria-label="Liquid balance trajectory chart"
                >
                  <defs>
                    <linearGradient id="tolvBalanceGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor={safeTrajectory.change >= 0 ? theme.incomeHex : theme.expenseHex}
                        stopOpacity="0.34"
                      />
                      <stop
                        offset="100%"
                        stopColor={safeTrajectory.change >= 0 ? theme.incomeHex : theme.expenseHex}
                        stopOpacity="0.01"
                      />
                    </linearGradient>
                  </defs>

                  <line
                    x1={balanceGeometry.padX}
                    y1={balanceGeometry.startRefY}
                    x2={balanceGeometry.width - balanceGeometry.padX}
                    y2={balanceGeometry.startRefY}
                    stroke={theme.mutedStrokeHex}
                    strokeWidth="1.2"
                    strokeDasharray="3 3"
                    opacity="0.65"
                  />

                  <path fill="url(#tolvBalanceGrad)" d={balanceGeometry.areaPath} />
                  <path
                    fill="none"
                    stroke={safeTrajectory.change >= 0 ? theme.incomeHex : theme.expenseHex}
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    d={balanceGeometry.linePath}
                  />

                  {balanceGeometry.coords[activeBalanceIdx] && (
                    <line
                      x1={balanceGeometry.coords[activeBalanceIdx].x}
                      y1={balanceGeometry.padTop}
                      x2={balanceGeometry.coords[activeBalanceIdx].x}
                      y2={balanceGeometry.height - balanceGeometry.padBottom}
                      stroke={theme.accentHex}
                      strokeWidth="1.2"
                      strokeDasharray="2.5 2.5"
                    />
                  )}

                  {balanceGeometry.coords.map((coord, idx) => {
                    const isActive = idx === activeBalanceIdx;
                    const pointLabel = coord.pt?.fullLabel || coord.pt?.label || `Point ${idx + 1}`;
                    return (
                      <g
                        key={coord.pt?.fullLabel ? `${coord.pt.fullLabel}-${idx}` : `pt-${idx}`}
                        role="button"
                        tabIndex={0}
                        aria-label={`${pointLabel}: ${formatAmount(coord.pt?.balance ?? 0)}`}
                        className="cursor-pointer focus:outline-none"
                        onClick={() => {
                          playQuickChip();
                          setSelectedBalanceIdx(idx);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            playQuickChip();
                            setSelectedBalanceIdx(idx);
                          }
                        }}
                      >
                        <circle cx={coord.x} cy={coord.y} r="10" fill="transparent" />
                        <circle
                          cx={coord.x}
                          cy={coord.y}
                          r={isActive ? 4.4 : 2.1}
                          fill={
                            isActive
                              ? theme.accentHex
                              : safeTrajectory.change >= 0
                              ? theme.incomeHex
                              : theme.expenseHex
                          }
                          stroke={theme.outlineHex}
                          strokeWidth={isActive ? 1.6 : 0.8}
                        />
                      </g>
                    );
                  })}
                </svg>
                <div className={`flex items-center justify-between text-[10px] font-semibold tabular-nums ${theme.textMuted}`}>
                  <span>Start {formatAmount(safeTrajectory.startBalance)}</span>
                  <span>Tap points to scrub</span>
                  <span>End {formatAmount(safeTrajectory.endBalance)}</span>
                </div>
              </>
            ) : (
              <p className={`text-xs font-medium py-6 text-center ${theme.textMuted}`}>
                Current balance: {formatAmount(safeTrajectory.endBalance)}
              </p>
            )}
          </div>

          {/* Income vs Spend Comparison Bars */}
          <div className={`p-4 rounded-3xl space-y-2.5 xl:col-span-6 ${theme.card}`}>
            <div className="flex items-start justify-between gap-2 flex-wrap">
              <div className="min-w-0">
                <h4 className={`text-xs font-display font-bold ${theme.textPrimary}`}>
                  {trendMode === 'dual' ? 'Income vs Spend' : 'Spend Trend'}
                </h4>
                {selectedDualBar && (
                  <div className="mt-1 flex max-w-full items-center gap-1.5 flex-wrap">
                    <span className={`max-w-full truncate px-2.5 py-0.5 rounded-full text-[11px] font-display font-bold tabular-nums ${subtleWellClass} ${theme.textAccent}`}>
                      {selectedDualBar.fullDateLabel} ·{' '}
                      {trendMode === 'dual'
                        ? `In +${formatAmount(selectedDualBar.income, { signed: false })} · Out -${formatAmount(selectedDualBar.spend, { signed: false })}`
                        : formatAmount(selectedDualBar.spend)}
                    </span>
                  </div>
                )}
              </div>
              <SegmentedControl
                theme={theme}
                variant="compact"
                soundMode="chip"
                ariaLabel="Trend chart mode"
                options={TREND_MODE_OPTIONS}
                value={trendMode}
                onChange={setTrendMode}
              />
            </div>

            <div
              className="grid gap-1.5 items-end h-32 pt-2"
              style={{ gridTemplateColumns: `repeat(${Math.max(1, dualBars.length)}, minmax(0, 1fr))` }}
            >
              {dualBars.map((bar, index) => {
                const isSelected = activeBarIdx === index;
                const spendPct =
                  bar.spend > 0 ? Math.max(12, Math.round((bar.spend / maxTrendBarScale) * 100)) : 0;
                const incomePct =
                  bar.income > 0 ? Math.max(12, Math.round((bar.income / maxTrendBarScale) * 100)) : 0;
                const labelParts = analyticsData.effectiveDays > 7 ? String(bar.label || '').split(' ') : null;

                return (
                  <button
                    key={bar.fullDateLabel || bar.label || index}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`${bar.fullDateLabel}: Spend ${formatAmount(bar.spend)}, Income ${formatAmount(bar.income)}`}
                    onClick={() => {
                      playQuickChip();
                      setSelectedBarIdx(index);
                    }}
                    className="group flex flex-col items-center justify-end h-full gap-1.5 min-w-0 cursor-pointer"
                  >
                    <span
                      className={`h-3.5 flex items-center justify-center text-[10px] font-display font-bold tabular-nums leading-none ${
                        isSelected ? theme.textAccent : theme.textMuted
                      }`}
                    >
                      {trendMode === 'dual'
                        ? bar.income > 0 || bar.spend > 0
                          ? `${bar.net >= 0 ? '+' : '-'}${formatCompactNumber(Math.abs(bar.net))}`
                          : ''
                        : bar.spend > 0
                        ? formatCompactNumber(bar.spend)
                        : ''}
                    </span>

                    <div
                      className={`w-full flex-1 flex items-end justify-center gap-0.5 pb-1 border-b border-dashed ${theme.divider}`}
                    >
                      {trendMode === 'dual' ? (
                        bar.income > 0 || bar.spend > 0 ? (
                          <>
                            <div
                              style={{ height: `${Math.max(incomePct, bar.income > 0 ? 12 : 4)}%` }}
                              className={`w-[42%] max-w-[14px] rounded-t-lg rounded-b-sm transition-all duration-300 ${
                                bar.income > 0
                                  ? `${theme.incomeBar} border ${theme.badgeBorder} ${isSelected ? 'opacity-100 -translate-y-0.5' : 'opacity-85 group-hover:opacity-100'}`
                                  : `${theme.barEmptyIdle} opacity-35`
                              }`}
                            />
                            <div
                              style={{ height: `${Math.max(spendPct, bar.spend > 0 ? 12 : 4)}%` }}
                              className={`w-[42%] max-w-[14px] rounded-t-lg rounded-b-sm transition-all duration-300 ${
                                bar.spend > 0
                                  ? `${isSelected ? `${theme.barSelected} -translate-y-0.5` : `${theme.expenseBar} border ${theme.badgeBorder} opacity-90 group-hover:opacity-100`}`
                                  : `${theme.barEmptyIdle} opacity-35`
                              }`}
                            />
                          </>
                        ) : (
                          <div
                            className={`w-full max-w-[20px] h-1.5 rounded-full ${
                              isSelected ? theme.barEmptySelected : bar.isToday ? `${theme.infoBar} opacity-80` : theme.barEmptyIdle
                            }`}
                          />
                        )
                      ) : bar.spend > 0 ? (
                        <div
                          style={{ height: `${spendPct}%` }}
                          className={`w-full max-w-[28px] rounded-t-xl rounded-b-lg transition-all duration-300 spring-ease ${
                            isSelected
                              ? `${theme.barSelected} -translate-y-0.5`
                              : bar.isToday
                              ? `${theme.infoBar} border ${theme.badgeBorder}`
                              : `${theme.expenseBar} border ${theme.badgeBorder} opacity-90 group-hover:opacity-100`
                          }`}
                        />
                      ) : (
                        <div
                          className={`w-full max-w-[20px] h-1.5 rounded-full ${
                            isSelected ? theme.barEmptySelected : bar.isToday ? `${theme.infoBar} opacity-80` : theme.barEmptyIdle
                          }`}
                        />
                      )}
                    </div>

                    <div
                      className={`flex flex-col items-center justify-start leading-none pt-0.5 ${
                        analyticsData.effectiveDays > 7 ? 'h-[30px]' : 'h-[22px]'
                      }`}
                    >
                      {labelParts && labelParts.length === 2 ? (
                        <>
                          <span
                            className={`text-[10.5px] font-display font-bold tabular-nums ${
                              isSelected || bar.isToday ? theme.textAccent : theme.textSecondary
                            }`}
                          >
                            {labelParts[0]}
                          </span>
                          <span className={`text-[8.5px] font-semibold uppercase ${theme.textMuted}`}>
                            {labelParts[1]}
                          </span>
                        </>
                      ) : (
                        <span
                          className={`text-[10.5px] font-display font-bold ${
                            isSelected || bar.isToday ? theme.textAccent : theme.textMuted
                          }`}
                        >
                          {bar.label}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Top Categories & Period Shifts */}
          {(analyticsData.categoryBreakdown.length > 0 || hasMovers) && (
            <div className={`p-4 rounded-3xl space-y-3 xl:col-span-6 ${theme.card}`}>
              <div className="flex items-center justify-between gap-2">
                <h4 className={`text-xs font-display font-bold ${theme.textPrimary}`}>Top Categories</h4>
                <button
                  type="button"
                  onClick={() => {
                    playQuickChip();
                    setActiveSection('spending');
                  }}
                  className={`inline-flex items-center gap-1 text-[11px] font-display font-bold tactile-press ${theme.textAccent}`}
                >
                  <span>All spending</span>
                  <ArrowRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                </button>
              </div>

              {hasMovers && (
                <div className="flex flex-wrap gap-1.5">
                  {movers.surges.map((cat) => (
                    <button
                      key={`surge-${cat.id}`}
                      type="button"
                      onClick={() => {
                        playQuickChip();
                        setSelectedDonutCatId(cat.id);
                        setActiveSection('spending');
                      }}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-display font-bold flex items-center gap-1.5 tactile-press ${theme.expenseSoft} border ${theme.badgeBorder}`}
                    >
                      <AppIcon icon={cat.icon} className="w-3.5 h-3.5" />
                      <span className="max-w-[110px] truncate">{cat.name}</span>
                      <span className="inline-flex items-center gap-0.5 tabular-nums">
                        <TrendingUp className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span>
                          +{formatAmount(cat.deltaAmount, { signed: false })}
                          {cat.deltaPct !== null ? ` (${cat.deltaPct}%)` : ''}
                        </span>
                      </span>
                    </button>
                  ))}
                  {movers.drops.map((cat) => (
                    <button
                      key={`drop-${cat.id}`}
                      type="button"
                      onClick={() => {
                        playQuickChip();
                        setSelectedDonutCatId(cat.id);
                        setActiveSection('spending');
                      }}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-display font-bold flex items-center gap-1.5 tactile-press ${theme.incomeSoft} border ${theme.incomeSoftBorder}`}
                    >
                      <AppIcon icon={cat.icon} className="w-3.5 h-3.5" />
                      <span className="max-w-[110px] truncate">{cat.name}</span>
                      <span className="inline-flex items-center gap-0.5 tabular-nums">
                        <TrendingDown className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span>
                          -{formatAmount(Math.abs(cat.deltaAmount), { signed: false })}
                          {cat.deltaPct !== null ? ` (${Math.abs(cat.deltaPct)}%)` : ''}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {analyticsData.categoryBreakdown.length > 0 && (
                <div className="space-y-2.5">
                  {analyticsData.categoryBreakdown.slice(0, 5).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        playQuickChip();
                        setSelectedDonutCatId(item.id);
                        setActiveSection('spending');
                      }}
                      className="w-full text-left space-y-1 cursor-pointer tactile-press"
                    >
                      <div className="flex items-center justify-between text-xs gap-2 tabular-nums">
                        <span className={`min-w-0 flex-1 font-display font-bold truncate flex items-center gap-1.5 ${theme.textPrimary}`}>
                          <AppIcon icon={item.icon} className="w-3.5 h-3.5" />
                          <span className="truncate">{item.name}</span>
                        </span>
                        <span className="shrink-0 flex items-center gap-1.5">
                          <span className={`font-display font-bold ${theme.textPrimary}`}>{formatAmount(item.amount)}</span>
                          <span className={`text-[10.5px] font-semibold ${theme.textMuted}`}>({item.pct}%)</span>
                        </span>
                      </div>
                      <div className={`w-full h-2 rounded-full overflow-hidden ${theme.trackBg}`}>
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.max(4, item.pct)}%`, backgroundColor: item.color }}
                        />
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
