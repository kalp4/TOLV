import React, { useMemo, useState } from 'react';
import { ArrowLeftRight, Calendar, ChevronDown, ChevronUp } from 'lucide-react';
import {
  convertCurrencyAmount,
  DEFAULT_RATES_USD,
  getCurrencyMeta,
  getExchangeRate,
  normalizeCurrencyCode,
  roundForCurrency
} from '../../currencies';
import { formatPeriodDateSpan } from '../../analytics';
import { playQuickChip } from '../../sounds';
import { CurrencyBadge } from '../AppIcon';
import { CurrencySearchPanel, SegmentedControl, SelectionChip, StatementDownloadButton } from '../Controls';

const RANGE_PRESETS = [
  { id: 'week', label: '7D' },
  { id: 'month', label: 'This Month' },
  { id: 'last_month', label: 'Last Month' },
  { id: '30d', label: '30D' },
  { id: '90d', label: '90D' },
  { id: 'all', label: 'All' },
  {
    id: 'custom',
    label: (
      <span className="inline-flex items-center gap-1">
        <Calendar className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>Custom</span>
      </span>
    )
  }
];

const INSIGHTS_SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'spending', label: 'Spending' },
  { id: 'cashflow', label: 'Cash Flow' }
];

function sanitizeConverterInput(raw) {
  const cleaned = String(raw || '').replace(/[^0-9.]/g, '');
  const dotIdx = cleaned.indexOf('.');
  return dotIdx === -1
    ? cleaned
    : `${cleaned.slice(0, dotIdx + 1)}${cleaned.slice(dotIdx + 1).replace(/\./g, '')}`;
}

function formatUnitFx(rate, targetCode) {
  const meta = getCurrencyMeta(targetCode);
  const digits = rate >= 100 ? 2 : rate >= 1 ? 4 : 6;
  const formatted = Number(rate || 0).toLocaleString(meta.locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits
  });
  const needsSpace = /[A-Za-z0-9\u0600-\u06FF]$/.test(meta.symbol);
  return `${needsSpace ? `${meta.symbol} ` : meta.symbol}${formatted}`;
}

export function InsightsControls({
  theme,
  analyticsRange,
  setAnalyticsRange,
  dataSpanDays = 0,
  periodStartAt = null,
  periodEndAt = null,
  customStartDate,
  setCustomStartDate,
  customEndDate,
  setCustomEndDate,
  activeSection,
  setActiveSection,
  availableCurrencies,
  activeCurrency,
  activeCurrencyMeta,
  homeCurrency,
  homeCurrencyMeta,
  hasMultipleCurrencies,
  fxRates,
  fxRatesUpdatedAt,
  formatAmount,
  onSelectCurrency,
  onResetSelection,
  onOpenStatement
}) {
  const [showHomeBreakdown, setShowHomeBreakdown] = useState(false);
  const [showConverter, setShowConverter] = useState(false);

  const effectiveRates = fxRates || DEFAULT_RATES_USD;
  const normalizedHome = normalizeCurrencyCode(homeCurrency, 'INR');
  const safeDataSpanDays = Math.max(0, Math.round(Number(dataSpanDays) || 0));
  const allRangeDateText =
    analyticsRange === 'all' && safeDataSpanDays > 0
      ? formatPeriodDateSpan(periodStartAt, periodEndAt)
      : '';
  const [converterFromState, setConverterFrom] = useState(() => {
    const startActive = normalizeCurrencyCode(activeCurrency || normalizedHome, normalizedHome);
    if (startActive !== normalizedHome) return startActive;
    return normalizedHome === 'USD' ? 'EUR' : 'USD';
  });
  const [converterToState, setConverterTo] = useState(null);
  const converterTo = converterToState?.baseHome === normalizedHome ? converterToState.code : normalizedHome;
  const converterFrom =
    converterFromState === converterTo ? (converterTo === 'USD' ? 'EUR' : 'USD') : converterFromState;
  const [converterEditSide, setConverterEditSide] = useState('from');
  const [converterRawAmount, setConverterRawAmount] = useState('100');
  const [converterPickerSide, setConverterPickerSide] = useState(null);

  const converterFromMeta = getCurrencyMeta(converterFrom);
  const converterToMeta = getCurrencyMeta(converterTo);
  const converterQuickRate = getExchangeRate(converterFrom, converterTo, effectiveRates);
  const converterInverseRate = getExchangeRate(converterTo, converterFrom, effectiveRates);

  const converterNumericInput = parseFloat(converterRawAmount) || 0;
  const converterFromDisplay =
    converterEditSide === 'from'
      ? converterRawAmount
      : converterRawAmount === ''
      ? ''
      : String(convertCurrencyAmount(converterNumericInput, converterTo, converterFrom, effectiveRates));
  const converterToDisplay =
    converterEditSide === 'to'
      ? converterRawAmount
      : converterRawAmount === ''
      ? ''
      : String(convertCurrencyAmount(converterNumericInput, converterFrom, converterTo, effectiveRates));

  const homeCurrencyTotals = useMemo(() => {
    if (!availableCurrencies.length) {
      return { holdings: 0, periodSpend: 0, periodIncome: 0, perCurrency: [] };
    }
    let holdings = 0;
    let periodSpend = 0;
    let periodIncome = 0;
    const perCurrency = availableCurrencies.map((entry) => {
      const convertedBalance = convertCurrencyAmount(entry.balance, entry.code, homeCurrencyMeta.code, effectiveRates);
      const convertedSpend = convertCurrencyAmount(entry.spend, entry.code, homeCurrencyMeta.code, effectiveRates);
      const convertedIncome = convertCurrencyAmount(entry.income, entry.code, homeCurrencyMeta.code, effectiveRates);
      holdings += convertedBalance;
      periodSpend += convertedSpend;
      periodIncome += convertedIncome;
      return { ...entry, convertedBalance, convertedSpend, convertedIncome };
    });
    return {
      holdings: roundForCurrency(holdings, homeCurrencyMeta.code),
      periodSpend: roundForCurrency(periodSpend, homeCurrencyMeta.code),
      periodIncome: roundForCurrency(periodIncome, homeCurrencyMeta.code),
      perCurrency
    };
  }, [availableCurrencies, homeCurrencyMeta.code, effectiveRates]);

  const handleSelectConverterCurrency = (pickedCode) => {
    const nextCode = normalizeCurrencyCode(pickedCode, converterTo);
    if (converterPickerSide === 'from') {
      if (nextCode === converterTo) setConverterTo({ baseHome: normalizedHome, code: converterFrom });
      setConverterFrom(nextCode);
    } else if (converterPickerSide === 'to') {
      if (nextCode === converterFrom) setConverterFrom(converterTo);
      setConverterTo({ baseHome: normalizedHome, code: nextCode });
    }
    setConverterPickerSide(null);
  };

  const handleSwapConverter = () => {
    playQuickChip();
    setConverterFrom(converterTo);
    setConverterTo({ baseHome: normalizedHome, code: converterFrom });
    setConverterPickerSide(null);
  };

  return (
    <div className="space-y-2 shrink-0">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="lg:flex-1 lg:min-w-0 flex gap-1.5 overflow-x-auto touch-pan-x overscroll-x-contain no-scrollbar -mx-3 px-3 -mt-2 pt-2 -mb-3 pb-4 md:flex-wrap md:overflow-visible md:mx-0 md:px-0 md:mt-0 md:pt-0.5 md:mb-0 md:pb-0.5">
          {RANGE_PRESETS.map((preset) => (
            <SelectionChip
              key={preset.id}
              theme={theme}
              active={analyticsRange === preset.id}
              onClick={() => {
                if (analyticsRange !== preset.id) playQuickChip();
                setAnalyticsRange(preset.id);
                onResetSelection('range');
              }}
            >
              {preset.label}
            </SelectionChip>
          ))}
        </div>

        <div className="lg:w-[310px] xl:w-[340px] shrink-0">
          <SegmentedControl
            theme={theme}
            ariaLabel="Insights sections"
            options={INSIGHTS_SECTIONS}
            value={activeSection}
            onChange={setActiveSection}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          {availableCurrencies.length > 1 ? (
            <div className="flex items-center gap-1.5 overflow-x-auto touch-pan-x overscroll-x-contain no-scrollbar -mx-3 px-3 -mt-2 pt-2 -mb-3 pb-4">
              {availableCurrencies.map((entry) => (
                <SelectionChip
                  key={entry.code}
                  theme={theme}
                  active={activeCurrency === entry.code}
                  onClick={() => {
                    playQuickChip();
                    onSelectCurrency?.(entry.code);
                    onResetSelection('currency');
                  }}
                >
                  <CurrencyBadge
                    code={entry.code}
                    symbol={entry.symbol}
                    variant="symbol"
                    active={activeCurrency === entry.code}
                    size="xs"
                    theme={theme}
                  />
                  <span>{entry.code}</span>
                  <span className="opacity-75 tabular-nums">
                    {formatAmount(entry.balance, { maximumFractionDigits: 0 }, entry.code)}
                  </span>
                </SelectionChip>
              ))}
            </div>
          ) : (
            <span className={`inline-flex items-center gap-1.5 text-[11px] font-display font-bold px-1 ${theme.textMuted}`}>
              <CurrencyBadge
                code={activeCurrencyMeta.code}
                symbol={activeCurrencyMeta.symbol}
                variant="symbol"
                size="xs"
                theme={theme}
              />
              <span>{activeCurrencyMeta.code}</span>
            </span>
          )}

          <div className="flex items-center gap-1.5 flex-wrap ml-auto">
            {onOpenStatement && <StatementDownloadButton theme={theme} onClick={onOpenStatement} />}
            <button
              type="button"
              aria-expanded={showConverter}
              onClick={() => {
                playQuickChip();
                setShowConverter((prev) => {
                  const next = !prev;
                  if (next) setShowHomeBreakdown(false);
                  return next;
                });
                setConverterPickerSide(null);
              }}
              className={`px-3 py-1 rounded-full text-[11px] font-display font-bold tabular-nums flex items-center gap-1.5 shrink-0 border tactile-press ${
                showConverter ? theme.pillActive : `${theme.pillIdle} ${theme.badgeBorder}`
              }`}
            >
              <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Convert</span>
              {showConverter ? (
                <ChevronUp className="w-3 h-3 opacity-65 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-3 h-3 opacity-65 shrink-0" aria-hidden="true" />
              )}
            </button>

            {(availableCurrencies.length > 1 && hasMultipleCurrencies) && (
              <button
                type="button"
                aria-expanded={showHomeBreakdown}
                onClick={() => {
                  playQuickChip();
                  setShowHomeBreakdown((prev) => {
                    const next = !prev;
                    if (next) {
                      setShowConverter(false);
                      setConverterPickerSide(null);
                    }
                    return next;
                  });
                }}
                className={`max-w-full min-w-0 px-3 py-1 rounded-full text-[11px] font-display font-bold tabular-nums flex items-center gap-1.5 shrink-0 border tactile-press ${
                  showHomeBreakdown ? theme.pillActive : `${theme.pillIdle} ${theme.badgeBorder}`
                }`}
              >
                <CurrencyBadge
                  code={homeCurrencyMeta.code}
                  symbol={homeCurrencyMeta.symbol}
                  variant="symbol"
                  active={showHomeBreakdown}
                  size="xs"
                  theme={theme}
                />
                <span className="truncate">
                  Total ({homeCurrencyMeta.code}): ≈{' '}
                  {formatAmount(homeCurrencyTotals.holdings, { maximumFractionDigits: 0 }, homeCurrencyMeta.code)}
                </span>
                {showHomeBreakdown ? (
                  <ChevronUp className="w-3 h-3 opacity-65 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-3 h-3 opacity-65 shrink-0" aria-hidden="true" />
                )}
              </button>
            )}
          </div>
        </div>

        {showConverter && (
          <div className={`p-3 rounded-2xl space-y-2.5 max-h-[55dvh] overflow-y-auto custom-scroll animate-tab ${theme.cardSubtle}`}>
            <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
              <span className={`font-display font-bold tabular-nums ${theme.textPrimary}`}>
                1 {converterFromMeta.code} = {formatUnitFx(converterQuickRate, converterTo)}
                <span className={`ml-2 font-semibold ${theme.textMuted}`}>
                  · 1 {converterToMeta.code} = {formatUnitFx(converterInverseRate, converterFrom)}
                </span>
              </span>
              {fxRatesUpdatedAt && !Number.isNaN(Date.parse(fxRatesUpdatedAt)) && (
                <span className={`text-[10px] font-medium ${theme.textMuted}`}>
                  Rates · {new Date(fxRatesUpdatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                </span>
              )}
            </div>

            <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2">
              {[
                { side: 'from', meta: converterFromMeta, value: converterFromDisplay, label: 'Convert from amount' },
                { side: 'to', meta: converterToMeta, value: converterToDisplay, label: 'Convert to amount' }
              ].map((item, idx) => {
                const isPickingThis = converterPickerSide === item.side;
                return (
                  <React.Fragment key={item.side}>
                    {idx === 1 && (
                      <button
                        type="button"
                        onClick={handleSwapConverter}
                        aria-label="Swap currencies"
                        title="Swap currencies"
                        className={`self-center w-8 h-8 rounded-full flex items-center justify-center text-xs font-display font-bold shrink-0 border tactile-press ${theme.pillIdle} ${theme.badgeBorder}`}
                      >
                        <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      </button>
                    )}
                    <div className={`flex-1 min-w-0 p-1.5 pl-2 pr-3 rounded-2xl flex items-center gap-2 ${theme.input}`}>
                      <button
                        type="button"
                        aria-expanded={isPickingThis}
                        onClick={() => {
                          playQuickChip();
                          setConverterPickerSide((prev) => (prev === item.side ? null : item.side));
                        }}
                        className={`px-2.5 py-1 rounded-xl text-xs font-display font-bold flex items-center gap-1.5 shrink-0 tactile-press ${
                          isPickingThis ? theme.pillActive : theme.pillIdle
                        }`}
                      >
                        <CurrencyBadge
                          code={item.meta.code}
                          symbol={item.meta.symbol}
                          variant="symbol"
                          active={isPickingThis}
                          size="xs"
                          theme={theme}
                        />
                        <span>{item.meta.code}</span>
                        {isPickingThis ? (
                          <ChevronUp className="w-3 h-3 opacity-70 shrink-0" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="w-3 h-3 opacity-70 shrink-0" aria-hidden="true" />
                        )}
                      </button>

                      <div className="flex-1 min-w-0 flex items-center justify-end gap-1">
                        <span className={`text-xs font-display font-bold shrink-0 ${theme.textMuted}`}>
                          {item.meta.symbol}
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label={item.label}
                          placeholder="0"
                          value={item.value}
                          onChange={(e) => {
                            setConverterEditSide(item.side);
                            setConverterRawAmount(sanitizeConverterInput(e.target.value));
                          }}
                          className={`min-w-0 w-full text-right bg-transparent text-[16px] md:text-sm leading-snug font-display font-bold tabular-nums focus:outline-none ${theme.textPrimary}`}
                        />
                      </div>
                    </div>
                  </React.Fragment>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 overflow-x-auto touch-pan-x no-scrollbar -mx-2.5 px-2.5 -mt-2 pt-2 -mb-3 pb-4">
                {[1, 10, 100, 1000, 5000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      playQuickChip();
                      setConverterEditSide('from');
                      setConverterRawAmount(String(preset));
                    }}
                    className={`px-2.5 py-1 rounded-full text-[10.5px] font-display font-bold tabular-nums shrink-0 tactile-press ${
                      converterEditSide === 'from' && Number(converterRawAmount) === preset
                        ? theme.pillActive
                        : theme.pillIdle
                    }`}
                  >
                    {preset.toLocaleString('en-US')}
                  </button>
                ))}
              </div>
              <span className={`text-[10.5px] font-semibold truncate ${theme.textMuted}`}>
                {converterFromMeta.name} → {converterToMeta.name}
              </span>
            </div>

            {converterPickerSide && (
              <CurrencySearchPanel
                theme={theme}
                activeCode={converterPickerSide === 'from' ? converterFrom : converterTo}
                onSelect={handleSelectConverterCurrency}
                maxHeightClass="max-h-48"
                trailingAction={
                  <button
                    type="button"
                    onClick={() => {
                      playQuickChip();
                      setConverterPickerSide(null);
                    }}
                    className={`px-3 py-1.5 rounded-full text-xs font-display font-bold shrink-0 tactile-press ${theme.pillActive}`}
                  >
                    Done
                  </button>
                }
              />
            )}
          </div>
        )}

        {showHomeBreakdown && availableCurrencies.length > 1 && hasMultipleCurrencies && (
          <div className={`p-3 rounded-2xl space-y-2 max-h-[45dvh] overflow-y-auto custom-scroll animate-tab ${theme.cardSubtle}`}>
            <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
              <span className={`font-display font-bold ${theme.textPrimary}`}>
                Combined Portfolio in {homeCurrencyMeta.name} ({homeCurrencyMeta.code})
                {fxRatesUpdatedAt && !Number.isNaN(Date.parse(fxRatesUpdatedAt)) && (
                  <span className={`ml-1.5 text-[10px] font-medium ${theme.textMuted}`}>
                    · Rates {new Date(fxRatesUpdatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                  </span>
                )}
              </span>
              <div className="flex items-center gap-3 tabular-nums font-display font-bold">
                <span className={theme.expenseText}>
                  Period Spend: ≈ {formatAmount(homeCurrencyTotals.periodSpend, { maximumFractionDigits: 0 }, homeCurrencyMeta.code)}
                </span>
                <span className={theme.incomeText}>
                  Holdings: ≈ {formatAmount(homeCurrencyTotals.holdings, { maximumFractionDigits: 0 }, homeCurrencyMeta.code)}
                </span>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {homeCurrencyTotals.perCurrency.map((entry) => (
                <span
                  key={entry.code}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10.5px] font-display font-bold tabular-nums ${theme.well} ${theme.textSecondary}`}
                >
                  <CurrencyBadge code={entry.code} variant="code" size="xs" theme={theme} />
                  <span>
                    {formatAmount(entry.balance, { maximumFractionDigits: 0 }, entry.code)}
                    {entry.code !== homeCurrencyMeta.code
                      ? ` ≈ ${formatAmount(entry.convertedBalance, { maximumFractionDigits: 0 }, homeCurrencyMeta.code)}`
                      : ''}
                  </span>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {analyticsRange === 'all' && (
        <div
          className={`px-3.5 py-2 rounded-2xl flex items-center justify-between gap-x-3 gap-y-1 flex-wrap text-[11px] font-display font-semibold animate-tab ${theme.cardSubtle} ${theme.textSecondary}`}
        >
          <span className="inline-flex items-center gap-1.5 min-w-0">
            <Calendar className={`w-3.5 h-3.5 shrink-0 ${theme.textAccent}`} aria-hidden="true" />
            <span>
              Selecting from{' '}
              <strong className={`font-bold tabular-nums ${theme.textPrimary}`}>
                {safeDataSpanDays.toLocaleString('en-US')} {safeDataSpanDays === 1 ? 'day' : 'days'}
              </strong>
              {hasMultipleCurrencies ? ` of ${activeCurrency} data` : ' of data'}
            </span>
          </span>
          <span className={`text-[10.5px] font-sans font-semibold tabular-nums ${theme.textMuted}`}>
            {allRangeDateText || 'No logged entries yet'}
          </span>
        </div>
      )}

      {analyticsRange === 'custom' && (
        <div className={`p-3 rounded-3xl grid grid-cols-1 sm:grid-cols-2 lg:max-w-md gap-2.5 animate-tab ${theme.card}`}>
          {[
            { label: 'From Date', value: customStartDate, onChange: setCustomStartDate },
            { label: 'To Date', value: customEndDate, onChange: setCustomEndDate }
          ].map((field) => (
            <div key={field.label} className="space-y-1 min-w-0">
              <label className={`block truncate text-[10.5px] font-display font-bold uppercase px-1 ${theme.textMuted}`}>
                {field.label}
              </label>
              <input
                type="date"
                value={field.value}
                onChange={(e) => field.onChange(e.target.value)}
                className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2 text-[16px] leading-snug font-sans font-bold focus:outline-none ${theme.input}`}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
