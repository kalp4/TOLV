export const MS_PER_DAY = 86400000;

const SLIDING_WINDOWS = {
  week: { offsetDays: 6, label: 'Last 7 Days', daysCount: 7 },
  '30d': { offsetDays: 29, label: 'Last 30 Days', daysCount: 30 },
  '90d': { offsetDays: 89, label: 'Last 90 Days', daysCount: 90 }
};

export function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

export function endOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

export function utcDayIndex(date) {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_PER_DAY);
}

export function createDayGroupFormatter(now = new Date()) {
  const todayStr = now.toDateString();
  const yesterdayStr = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString();
  const currentYear = now.getFullYear();

  return (isoTimestamp) => {
    if (!isoTimestamp) return 'Recent';
    const date = new Date(isoTimestamp);
    if (isNaN(date.getTime())) return 'Recent';

    const dateStr = date.toDateString();
    if (dateStr === todayStr) return 'Today';
    if (dateStr === yesterdayStr) return 'Yesterday';

    return date.toLocaleDateString('en-IN', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      ...(date.getFullYear() !== currentYear ? { year: 'numeric' } : {})
    });
  };
}

export function formatDayGroupLabel(isoTimestamp) {
  return createDayGroupFormatter()(isoTimestamp);
}

export function formatTimeOnly(isoTimestamp) {
  if (!isoTimestamp) return '';
  const date = new Date(isoTimestamp);
  if (isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
}

export function resolvePeriodWindow(rangeKey, customStartStr, customEndStr, now = new Date()) {
  const todayStart = startOfDay(now);
  const todayEnd = endOfDay(now);

  const sliding = SLIDING_WINDOWS[rangeKey];
  if (sliding) {
    const start = new Date(todayStart);
    start.setDate(start.getDate() - sliding.offsetDays);
    return { start, end: todayEnd, label: sliding.label, daysCount: sliding.daysCount };
  }

  if (rangeKey === 'month') {
    return {
      start: new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0),
      end: todayEnd,
      label: 'This Month',
      daysCount: Math.max(1, now.getDate())
    };
  }

  if (rangeKey === 'last_month') {
    const end = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
    return {
      start: new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0),
      end,
      label: 'Last Month',
      daysCount: Math.max(1, end.getDate())
    };
  }

  if (rangeKey === 'custom') {
    const parsedStart = customStartStr ? new Date(`${customStartStr}T00:00:00`) : null;
    const parsedEnd = customEndStr ? new Date(`${customEndStr}T23:59:59.999`) : null;
    let start = parsedStart && !isNaN(parsedStart.getTime())
      ? parsedStart
      : new Date(now.getFullYear(), now.getMonth(), 1);
    let end = parsedEnd && !isNaN(parsedEnd.getTime()) ? parsedEnd : todayEnd;

    if (start > end) [start, end] = [startOfDay(end), endOfDay(start)];

    return {
      start: startOfDay(start),
      end: endOfDay(end),
      label: 'Custom Range',
      daysCount: Math.max(1, Math.round((endOfDay(end).getTime() - startOfDay(start).getTime()) / MS_PER_DAY))
    };
  }

  return { start: null, end: todayEnd, label: 'All Time', daysCount: null };
}

export function resolvePreviousPeriodWindow(rangeKey, activeWindow, now) {
  if (!activeWindow.start) return null;

  if (rangeKey === 'month') {
    const prevYear = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
    const prevMonth = now.getMonth() === 0 ? 11 : now.getMonth() - 1;
    const matchedDay = Math.min(now.getDate(), new Date(prevYear, prevMonth + 1, 0).getDate());
    return {
      start: new Date(prevYear, prevMonth, 1, 0, 0, 0, 0),
      end: new Date(prevYear, prevMonth, matchedDay, 23, 59, 59, 999)
    };
  }

  if (rangeKey === 'last_month') {
    return {
      start: new Date(now.getFullYear(), now.getMonth() - 2, 1, 0, 0, 0, 0),
      end: new Date(now.getFullYear(), now.getMonth() - 1, 0, 23, 59, 59, 999)
    };
  }

  const daysSpan = Math.max(1, activeWindow.daysCount || 1);
  const prevEnd = new Date(
    activeWindow.start.getFullYear(),
    activeWindow.start.getMonth(),
    activeWindow.start.getDate() - 1
  );
  const prevStart = new Date(prevEnd.getFullYear(), prevEnd.getMonth(), prevEnd.getDate() - (daysSpan - 1));
  return { start: startOfDay(prevStart), end: endOfDay(prevEnd) };
}

/**
 * Formats a compact human-readable calendar span between two epoch timestamps or Dates.
 */
export function formatPeriodDateSpan(startInput, endInput) {
  if (startInput === null || startInput === undefined || endInput === null || endInput === undefined) {
    return '';
  }
  const start = startInput instanceof Date ? startInput : new Date(startInput);
  const end = endInput instanceof Date ? endInput : new Date(endInput);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) return '';

  const sameYear = start.getFullYear() === end.getFullYear();
  const sameDay =
    sameYear && start.getMonth() === end.getMonth() && start.getDate() === end.getDate();

  if (sameDay) {
    return start.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  const startText = start.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' })
  });
  const endText = end.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `${startText} – ${endText}`;
}
