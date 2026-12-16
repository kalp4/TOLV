import { MS_PER_DAY, endOfDay, startOfDay, utcDayIndex } from './dateWindows.js';
import { roundMoney } from './splits.js';

export function buildTrendBars(expenseEntries, periodStartDate, periodEndDate, effectiveDays, now, decimals = 2) {
  const todayStartTs = startOfDay(now).getTime();
  const todayStr = now.toDateString();
  const startAnchor =
    periodStartDate ||
    new Date(startOfDay(periodEndDate).getTime() - (Math.max(7, effectiveDays) - 1) * MS_PER_DAY);

  const buckets = [];

  if (effectiveDays <= 7) {
    for (let i = effectiveDays - 1; i >= 0; i--) {
      const day = new Date(startOfDay(periodEndDate));
      day.setDate(day.getDate() - i);
      buckets.push({
        startMs: startOfDay(day).getTime(),
        endMs: endOfDay(day).getTime(),
        label: day.toLocaleDateString('en-US', { weekday: 'short' }),
        fullDateLabel: day.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }),
        isToday: day.toDateString() === todayStr,
        amount: 0
      });
    }
  } else {
    const baseDay = startOfDay(startAnchor);
    const totalDays = Math.max(7, effectiveDays);

    for (let i = 0; i < 7; i++) {
      const startOffset = Math.floor((i * totalDays) / 7);
      const endOffset = Math.max(startOffset, Math.floor(((i + 1) * totalDays) / 7) - 1);
      const rangeStart = new Date(baseDay);
      rangeStart.setDate(rangeStart.getDate() + startOffset);
      const rangeEndDay = new Date(baseDay);
      rangeEndDay.setDate(rangeEndDay.getDate() + endOffset);

      const shortLabel = rangeStart.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
      const fullDateLabel =
        rangeStart.toDateString() === rangeEndDay.toDateString()
          ? shortLabel
          : `${shortLabel} – ${rangeEndDay.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`;
      const startMs = rangeStart.getTime();
      const endMs = endOfDay(rangeEndDay).getTime();

      buckets.push({
        startMs,
        endMs,
        label: shortLabel,
        fullDateLabel,
        isToday: todayStartTs >= startMs && todayStartTs <= endMs,
        amount: 0
      });
    }
  }

  for (let i = 0; i < expenseEntries.length; i++) {
    const entry = expenseEntries[i];
    const ts = entry.ts;
    for (let b = 0; b < buckets.length; b++) {
      if (ts >= buckets[b].startMs && ts <= buckets[b].endMs) {
        buckets[b].amount += entry.personalAmount;
        break;
      }
    }
  }

  return buckets.map(({ label, fullDateLabel, isToday, amount }) => ({
    label,
    fullDateLabel,
    isToday,
    amount: roundMoney(amount, decimals)
  }));
}

export function computeZeroSpendStreaks(activeDayIdxSet, startDayIdx, endDayIdx) {
  if (endDayIdx < startDayIdx) {
    return { longestNoSpendStreak: 0, currentNoSpendStreak: 0 };
  }
  const span = endDayIdx - startDayIdx + 1;
  if (activeDayIdxSet.size === 0) {
    return { longestNoSpendStreak: span, currentNoSpendStreak: span };
  }

  const sorted = Array.from(activeDayIdxSet)
    .filter((d) => d >= startDayIdx && d <= endDayIdx)
    .sort((a, b) => a - b);

  if (sorted.length === 0) {
    return { longestNoSpendStreak: span, currentNoSpendStreak: span };
  }

  let longest = sorted[0] - startDayIdx;
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i] - sorted[i - 1] - 1;
    if (gap > longest) longest = gap;
  }
  const tail = Math.max(0, endDayIdx - sorted[sorted.length - 1]);
  if (tail > longest) longest = tail;

  return { longestNoSpendStreak: longest, currentNoSpendStreak: tail };
}

export function buildPaceSeries(
  dailyAmtByDayIdx,
  prevDailyAmtByDayIdx,
  startDayIdx,
  endDayIdx,
  prevStartDayIdx,
  totalDaysInScope,
  decimals = 2
) {
  const totalDays = Math.max(1, endDayIdx - startDayIdx + 1);
  const sampleCount = Math.min(totalDays, 12);
  const activeCumMap = new Map();
  let runningCur = 0;

  const sortedCur = Array.from(dailyAmtByDayIdx.entries())
    .filter(([idx]) => idx >= startDayIdx && idx <= endDayIdx)
    .sort((a, b) => a[0] - b[0]);

  let cursor = 0;
  const points = [];
  for (let s = 0; s < sampleCount; s++) {
    const offset = sampleCount === 1 ? 0 : Math.round((s * (totalDays - 1)) / (sampleCount - 1));
    const targetDayIdx = startDayIdx + offset;
    while (cursor < sortedCur.length && sortedCur[cursor][0] <= targetDayIdx) {
      runningCur += sortedCur[cursor][1];
      cursor++;
    }
    activeCumMap.set(s, roundMoney(runningCur, decimals));
  }

  const hasPrev = prevStartDayIdx !== null && prevDailyAmtByDayIdx.size > 0;
  const sortedPrev = hasPrev
    ? Array.from(prevDailyAmtByDayIdx.entries()).sort((a, b) => a[0] - b[0])
    : [];
  let prevCursor = 0;
  let runningPrev = 0;

  for (let s = 0; s < sampleCount; s++) {
    const offset = sampleCount === 1 ? 0 : Math.round((s * (totalDays - 1)) / (sampleCount - 1));
    const dayDate = new Date((startDayIdx + offset) * MS_PER_DAY);
    if (hasPrev) {
      const targetPrevIdx = prevStartDayIdx + offset;
      while (prevCursor < sortedPrev.length && sortedPrev[prevCursor][0] <= targetPrevIdx) {
        runningPrev += sortedPrev[prevCursor][1];
        prevCursor++;
      }
    }
    const dayNumber = offset + 1;
    points.push({
      dayNumber,
      progressPct: Math.round((dayNumber / Math.max(1, totalDaysInScope)) * 100),
      label: dayDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
      currentCum: activeCumMap.get(s) || 0,
      prevCum: hasPrev ? roundMoney(runningPrev, decimals) : null
    });
  }

  return points;
}

export function buildCalendarHeatmap(allDailyByDayIdx, now, decimals = 2) {
  const todayStart = startOfDay(now);
  const todayIdx = utcDayIndex(todayStart);
  const mondayOffset = (todayStart.getDay() + 6) % 7;
  const gridStartDate = new Date(todayStart);
  gridStartDate.setDate(todayStart.getDate() - mondayOffset - 28);
  const gridStartIdx = utcDayIndex(gridStartDate);

  const cells = [];
  let maxAmount = 0;
  for (let i = 0; i < 35; i++) {
    const dayIdx = gridStartIdx + i;
    const isFuture = dayIdx > todayIdx;
    const info = !isFuture ? allDailyByDayIdx.get(dayIdx) : null;
    const amount = info ? roundMoney(info.amount, decimals) : 0;
    if (amount > maxAmount) maxAmount = amount;
    const d = new Date(gridStartDate);
    d.setDate(gridStartDate.getDate() + i);
    cells.push({
      dayIdx,
      isFuture,
      isToday: dayIdx === todayIdx,
      dateLabel: d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }),
      dayNum: d.getDate(),
      amount,
      count: info?.count || 0
    });
  }

  return cells.map((cell) => {
    let level = 0;
    if (!cell.isFuture && cell.amount > 0 && maxAmount > 0) {
      const ratio = cell.amount / maxAmount;
      level = ratio >= 0.75 ? 4 : ratio >= 0.45 ? 3 : ratio >= 0.2 ? 2 : 1;
    }
    return { ...cell, level };
  });
}

export function buildDualTrendBars(
  expenseEntries,
  incomeEntries,
  periodStartDate,
  periodEndDate,
  effectiveDays,
  now,
  decimals = 2
) {
  const todayStartTs = startOfDay(now).getTime();
  const todayStr = now.toDateString();
  const startAnchor =
    periodStartDate ||
    new Date(startOfDay(periodEndDate).getTime() - (Math.max(7, effectiveDays) - 1) * MS_PER_DAY);

  const buckets = [];

  if (effectiveDays <= 7) {
    for (let i = effectiveDays - 1; i >= 0; i--) {
      const day = new Date(startOfDay(periodEndDate));
      day.setDate(day.getDate() - i);
      buckets.push({
        startMs: startOfDay(day).getTime(),
        endMs: endOfDay(day).getTime(),
        label: day.toLocaleDateString('en-US', { weekday: 'short' }),
        fullDateLabel: day.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }),
        isToday: day.toDateString() === todayStr,
        spend: 0,
        income: 0
      });
    }
  } else {
    const baseDay = startOfDay(startAnchor);
    const totalDays = Math.max(7, effectiveDays);

    for (let i = 0; i < 7; i++) {
      const startOffset = Math.floor((i * totalDays) / 7);
      const endOffset = Math.max(startOffset, Math.floor(((i + 1) * totalDays) / 7) - 1);
      const rangeStart = new Date(baseDay);
      rangeStart.setDate(rangeStart.getDate() + startOffset);
      const rangeEndDay = new Date(baseDay);
      rangeEndDay.setDate(rangeEndDay.getDate() + endOffset);

      const shortLabel = rangeStart.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
      const fullDateLabel =
        rangeStart.toDateString() === rangeEndDay.toDateString()
          ? shortLabel
          : `${shortLabel} – ${rangeEndDay.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`;
      const startMs = rangeStart.getTime();
      const endMs = endOfDay(rangeEndDay).getTime();

      buckets.push({
        startMs,
        endMs,
        label: shortLabel,
        fullDateLabel,
        isToday: todayStartTs >= startMs && todayStartTs <= endMs,
        spend: 0,
        income: 0
      });
    }
  }

  for (let i = 0; i < expenseEntries.length; i++) {
    const { ts, personalAmount } = expenseEntries[i];
    for (let b = 0; b < buckets.length; b++) {
      if (ts >= buckets[b].startMs && ts <= buckets[b].endMs) {
        buckets[b].spend += personalAmount;
        break;
      }
    }
  }

  for (let i = 0; i < incomeEntries.length; i++) {
    const { ts, amount } = incomeEntries[i];
    for (let b = 0; b < buckets.length; b++) {
      if (ts >= buckets[b].startMs && ts <= buckets[b].endMs) {
        buckets[b].income += amount;
        break;
      }
    }
  }

  return buckets.map(({ label, fullDateLabel, isToday, spend, income }) => {
    const s = roundMoney(spend, decimals);
    const inc = roundMoney(income, decimals);
    return {
      label,
      fullDateLabel,
      isToday,
      spend: s,
      income: inc,
      net: roundMoney(inc - s, decimals)
    };
  });
}

export function buildBalanceTrajectory(netDeltaByDayIdx, currentBalance, startDayIdx, endDayIdx, decimals = 2) {
  let netAfterEnd = 0;
  let netInsidePeriod = 0;

  for (const [dayIdx, delta] of netDeltaByDayIdx.entries()) {
    if (dayIdx > endDayIdx) netAfterEnd += delta;
    else if (dayIdx >= startDayIdx) netInsidePeriod += delta;
  }

  const endBalance = roundMoney(currentBalance - netAfterEnd, decimals);
  const startBalance = roundMoney(endBalance - netInsidePeriod, decimals);
  const totalDays = Math.max(1, endDayIdx - startDayIdx + 1);
  const sampleCount = Math.min(Math.max(2, totalDays + 1), 16);

  const sortedInPeriod = [];
  for (const [dayIdx, delta] of netDeltaByDayIdx.entries()) {
    if (dayIdx >= startDayIdx && dayIdx <= endDayIdx) sortedInPeriod.push([dayIdx, delta]);
  }
  sortedInPeriod.sort((a, b) => a[0] - b[0]);

  const points = [];
  let cursor = 0;
  let running = startBalance;

  const startLabel = new Date((startDayIdx - 1) * MS_PER_DAY).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC'
  });
  points.push({
    label: 'Start',
    fullLabel: `Before ${startLabel}`,
    balance: startBalance,
    deltaFromStart: 0
  });

  const checkpoints = sampleCount - 1;
  for (let s = 0; s < checkpoints; s++) {
    const offset = checkpoints === 1 ? totalDays - 1 : Math.round((s * (totalDays - 1)) / (checkpoints - 1));
    const targetDayIdx = startDayIdx + offset;
    while (cursor < sortedInPeriod.length && sortedInPeriod[cursor][0] <= targetDayIdx) {
      running += sortedInPeriod[cursor][1];
      cursor++;
    }
    const bal = roundMoney(running, decimals);
    const dayDate = new Date(targetDayIdx * MS_PER_DAY);
    const shortLbl = dayDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    points.push({
      label: shortLbl,
      fullLabel: shortLbl,
      balance: bal,
      deltaFromStart: roundMoney(bal - startBalance, decimals)
    });
  }

  const finalPoint = points[points.length - 1];
  const change = roundMoney(finalPoint.balance - startBalance, decimals);
  const changePct =
    Math.abs(startBalance) > 0 ? Math.round((change / Math.abs(startBalance)) * 1000) / 10 : null;

  let minBalance = startBalance;
  let maxBalance = startBalance;
  for (const pt of points) {
    if (pt.balance < minBalance) minBalance = pt.balance;
    if (pt.balance > maxBalance) maxBalance = pt.balance;
  }

  return {
    points,
    startBalance,
    endBalance: finalPoint.balance,
    change,
    changePct,
    minBalance,
    maxBalance
  };
}

export function detectRecurringExpenses(recentGroups, nowMs, decimals = 2) {
  const detected = [];

  for (const group of recentGroups.values()) {
    if (group.entries.length < 2) continue;

    const sorted = [...group.entries].sort((a, b) => a.ts - b.ts);
    const distinctDayEntries = [];
    for (const item of sorted) {
      const prev = distinctDayEntries[distinctDayEntries.length - 1];
      if (!prev || item.dayIdx !== prev.dayIdx) {
        distinctDayEntries.push({ ...item });
      }
    }
    if (distinctDayEntries.length < 2) continue;

    const gaps = [];
    for (let i = 1; i < distinctDayEntries.length; i++) {
      const diffDays = (distinctDayEntries[i].ts - distinctDayEntries[i - 1].ts) / MS_PER_DAY;
      if (diffDays >= 4) gaps.push(diffDays);
    }
    if (gaps.length === 0) continue;

    const sortedGaps = [...gaps].sort((a, b) => a - b);
    const medianGap = sortedGaps[Math.floor(sortedGaps.length / 2)];

    let cadence = null;
    let intervalDays = 30;
    let monthlyFactor = 1;
    let minGap = 24;
    let maxGap = 36;

    if (medianGap >= 5 && medianGap <= 9.5) {
      cadence = 'Weekly';
      intervalDays = 7;
      monthlyFactor = 4.33;
      minGap = 4;
      maxGap = 10.5;
    } else if (medianGap >= 12 && medianGap <= 17) {
      cadence = 'Biweekly';
      intervalDays = 14;
      monthlyFactor = 2.17;
      minGap = 11;
      maxGap = 18;
    } else if (medianGap >= 25 && medianGap <= 36) {
      cadence = 'Monthly';
      intervalDays = 30;
      monthlyFactor = 1;
      minGap = 23;
      maxGap = 37;
    }

    if (!cadence) continue;

    const consistentGaps = gaps.filter((g) => g >= minGap && g <= maxGap).length;
    if (consistentGaps / gaps.length < 0.6) continue;

    const amounts = distinctDayEntries.map((e) => e.amount).sort((a, b) => a - b);
    const medianAmount = amounts[Math.floor(amounts.length / 2)];
    if (medianAmount <= 0) continue;

    const withinTolerance = amounts.every((amt) => Math.abs(amt - medianAmount) / medianAmount <= 0.35);
    if (!withinTolerance) continue;

    const latest = distinctDayEntries[distinctDayEntries.length - 1];
    const nextTs = latest.ts + intervalDays * MS_PER_DAY;
    if (nowMs - nextTs > 25 * MS_PER_DAY) continue;

    const monthlyEquivalent = roundMoney(latest.amount * monthlyFactor, decimals);
    const daysUntil = Math.round((nextTs - nowMs) / MS_PER_DAY);

    detected.push({
      key: group.key,
      name: group.name,
      icon: group.icon,
      color: group.color,
      cadence,
      occurrences: distinctDayEntries.length,
      lastAmount: roundMoney(latest.amount, decimals),
      monthlyEquivalent,
      lastDateLabel: new Date(latest.ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
      nextDateLabel: new Date(nextTs).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
      daysUntil
    });
  }

  detected.sort((a, b) => b.monthlyEquivalent - a.monthlyEquivalent || b.occurrences - a.occurrences);

  const monthlyCommittedTotal = roundMoney(
    detected.reduce((sum, item) => sum + item.monthlyEquivalent, 0),
    decimals
  );

  return {
    items: detected.slice(0, 8),
    count: detected.length,
    monthlyCommittedTotal
  };
}

export function buildCashFlowSankey(totalIncome, totalExpense, netFlow, incomeBreakdown, categoryBreakdown, decimals = 2) {
  const pool = roundMoney(Math.max(totalIncome, totalExpense), decimals);
  if (pool <= 0) {
    return { pool: 0, sources: [], targets: [], surplus: 0, deficit: 0 };
  }

  const sources = [];
  if (totalIncome > 0) {
    const topSources = incomeBreakdown.slice(0, 4);
    let shownIncome = 0;
    for (const src of topSources) {
      shownIncome += src.amount;
      sources.push({
        id: `src-${src.id}`,
        name: src.name,
        icon: src.icon,
        amount: src.amount,
        sharePct: Math.round((src.amount / pool) * 100),
        color: src.color
      });
    }
    const remIncome = roundMoney(Math.max(0, totalIncome - shownIncome), decimals);
    if (remIncome > 0) {
      sources.push({
        id: 'src-other',
        name: 'Other Income',
        icon: 'wallet',
        amount: remIncome,
        sharePct: Math.round((remIncome / pool) * 100),
        color: '#34D399'
      });
    }
  }

  const deficit = netFlow < 0 ? roundMoney(Math.abs(netFlow), decimals) : 0;
  if (deficit > 0) {
    sources.push({
      id: 'src-reserves',
      name: totalIncome > 0 ? 'From Savings' : 'Cash Reserves',
      icon: 'landmark',
      amount: deficit,
      sharePct: Math.round((deficit / pool) * 100),
      color: '#FFB800'
    });
  }

  const targets = [];
  const surplus = netFlow > 0 ? roundMoney(netFlow, decimals) : 0;
  if (surplus > 0) {
    targets.push({
      id: 'tgt-savings',
      name: 'Net Saved',
      icon: 'sprout',
      amount: surplus,
      sharePct: Math.round((surplus / pool) * 100),
      color: '#00E676',
      isSavings: true
    });
  }

  const maxCatTargets = surplus > 0 ? 4 : 5;
  const topCats = categoryBreakdown.slice(0, maxCatTargets);
  let shownSpend = 0;
  for (const cat of topCats) {
    shownSpend += cat.amount;
    targets.push({
      id: `tgt-${cat.id}`,
      name: cat.name,
      icon: cat.icon,
      amount: cat.amount,
      sharePct: Math.round((cat.amount / pool) * 100),
      color: cat.color,
      isSavings: false
    });
  }
  const remSpend = roundMoney(Math.max(0, totalExpense - shownSpend), decimals);
  if (remSpend > 0) {
    targets.push({
      id: 'tgt-other',
      name: 'Other Spend',
      icon: 'package',
      amount: remSpend,
      sharePct: Math.round((remSpend / pool) * 100),
      color: '#94A3B8',
      isSavings: false
    });
  }

  return { pool, sources, targets, surplus, deficit };
}
