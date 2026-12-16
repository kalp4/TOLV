import React, { useMemo, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { getContrastInkColor } from '../constants';
import { formatCurrencyAmount, getCurrencyMeta, normalizeCurrencyCode } from '../currencies';
import { playCopy, playError, playQuickChip } from '../sounds';
import {
  STATEMENT_PRINT_CSS,
  STATEMENT_RANGE_PRESETS,
  buildStatementBodyMarkup,
  buildStatementFilename,
  buildStatementHtml,
  buildStatementModel,
  formatStatementDateInput,
  resolveStatementPeriod
} from '../statement';
import { AppIcon } from './AppIcon';
import { BottomSheet, SegmentedControl, SelectionChip } from './Controls';
import { useLedgerState, useUiState, useWorkspaceActions } from '../hooks/useWorkspace';

const EMPTY_ARRAY = [];

const LAYOUT_OPTIONS = [
  { id: 'by_account', label: 'By Account' },
  { id: 'combined', label: 'Combined' }
];

function triggerStatementPrint(model, showToast) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const filename = buildStatementFilename(model);
  const bodyMarkup = buildStatementBodyMarkup(model);

  let host = document.getElementById('tolv-print-root');
  if (!host) {
    host = document.createElement('div');
    host.id = 'tolv-print-root';
    document.body.appendChild(host);
  }
  host.innerHTML = `<style>${STATEMENT_PRINT_CSS}</style>${bodyMarkup}`;

  const prevTitle = document.title;
  document.title = filename;

  let cleaned = false;
  let fallbackTimer = null;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (fallbackTimer) clearTimeout(fallbackTimer);
    window.removeEventListener('afterprint', cleanup);
    document.title = prevTitle;
    const node = document.getElementById('tolv-print-root');
    if (node) node.innerHTML = '';
  };

  window.addEventListener('afterprint', cleanup);
  fallbackTimer = setTimeout(cleanup, 60000);

  requestAnimationFrame(() => {
    try {
      window.print();
    } catch {
      cleanup();
      showToast?.('Unable to open browser print dialog.');
    }
  });
}

function triggerStatementHtmlDownload(model, showToast) {
  if (typeof document === 'undefined') return;
  const html = buildStatementHtml(model);
  const filename = `${buildStatementFilename(model)}.html`;
  const blob = new Blob([`\uFEFF${html}`], { type: 'text/html;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  playCopy();
  showToast?.(`Downloaded ${filename}`);
}

export function StatementModal(props = {}) {
  const wsUi = useUiState();
  const wsLedger = useLedgerState();
  const wsActions = useWorkspaceActions();

  const theme = props.theme ?? wsUi?.theme;
  const accounts = props.accounts ?? wsLedger?.accounts ?? EMPTY_ARRAY;
  const transactions = props.transactions ?? wsLedger?.transactions ?? EMPTY_ARRAY;
  const categories = props.categories ?? wsLedger?.categories ?? EMPTY_ARRAY;
  const homeCurrency = props.homeCurrency ?? wsLedger?.homeCurrency ?? 'INR';
  const fxRates = props.fxRates ?? wsLedger?.fxRates ?? null;
  const resolveTxCategory = props.resolveTxCategory ?? wsActions?.resolveTxCategory;
  const ownerEmail = props.ownerEmail ?? wsUi?.session?.user?.email ?? '';
  const initialRange =
    props.initialRange ?? wsUi?.statementDraft?.initialRange ?? 'month';
  const initialCustomStart =
    props.initialCustomStart ?? wsUi?.statementDraft?.initialCustomStart ?? '';
  const initialCustomEnd =
    props.initialCustomEnd ?? wsUi?.statementDraft?.initialCustomEnd ?? '';
  const initialAccountIds =
    props.initialAccountIds !== undefined
      ? props.initialAccountIds
      : wsUi?.statementDraft?.initialAccountIds ?? null;
  const showToast = props.showToast ?? wsActions?.showToast;
  const onClose = props.onClose ?? wsActions?.closeStatementModal;

  const baseHome = normalizeCurrencyCode(homeCurrency, 'INR');
  const [todayStr] = useState(() => formatStatementDateInput(new Date()));

  const [rangeKey, setRangeKey] = useState(() =>
    STATEMENT_RANGE_PRESETS.some((p) => p.id === initialRange) ? initialRange : 'month'
  );
  const [customStart, setCustomStart] = useState(() => {
    if (initialCustomStart) return initialCustomStart;
    return resolveStatementPeriod(initialRange, '', '').startStr || `${todayStr.slice(0, 8)}01`;
  });
  const [customEnd, setCustomEnd] = useState(() => initialCustomEnd || todayStr);

  const [selectedIds, setSelectedIds] = useState(() => {
    const validIds = new Set(accounts.map((a) => a.id));
    if (Array.isArray(initialAccountIds) && initialAccountIds.length > 0) {
      const filtered = initialAccountIds.filter((id) => validIds.has(id));
      if (filtered.length > 0) return filtered;
    }
    return accounts.map((a) => a.id);
  });

  const [layoutMode, setLayoutMode] = useState('by_account');
  const [includeCategories, setIncludeCategories] = useState(true);
  const [showPreview, setShowPreview] = useState(false);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const activePeriod = useMemo(
    () => resolveStatementPeriod(rangeKey, customStart, customEnd),
    [rangeKey, customStart, customEnd]
  );

  const statementModel = useMemo(
    () =>
      buildStatementModel({
        transactions,
        accounts,
        selectedAccountIds: selectedIds,
        categories,
        rangeKey,
        customStartDate: customStart,
        customEndDate: customEnd,
        homeCurrency: baseHome,
        fxRates,
        resolveTxCategory,
        accountOwnerEmail: ownerEmail,
        layoutMode,
        includeCategories
      }),
    [
      transactions,
      accounts,
      selectedIds,
      categories,
      rangeKey,
      customStart,
      customEnd,
      baseHome,
      fxRates,
      resolveTxCategory,
      ownerEmail,
      layoutMode,
      includeCategories
    ]
  );

  const previewHtmlMarkup = useMemo(
    () => (showPreview && selectedIds.length > 0 ? buildStatementBodyMarkup(statementModel) : ''),
    [showPreview, selectedIds.length, statementModel]
  );

  const allSelected = accounts.length > 0 && selectedIds.length === accounts.length;

  const toggleAccount = (accountId) => {
    playQuickChip();
    setSelectedIds((prev) =>
      prev.includes(accountId) ? prev.filter((id) => id !== accountId) : [...prev, accountId]
    );
  };

  const handleSelectPreset = (nextRange) => {
    if (rangeKey !== nextRange) playQuickChip();
    setRangeKey(nextRange);
    if (nextRange !== 'custom' && nextRange !== 'all') {
      const resolved = resolveStatementPeriod(nextRange, customStart, customEnd);
      if (resolved.startStr) setCustomStart(resolved.startStr);
      if (resolved.endStr) setCustomEnd(resolved.endStr);
    }
  };

  const handlePrintPdf = () => {
    if (selectedIds.length === 0) {
      playError();
      showToast?.('Select at least one account.');
      return;
    }
    playQuickChip();
    triggerStatementPrint(statementModel, showToast);
  };

  const handleDownloadFile = () => {
    if (selectedIds.length === 0) {
      playError();
      showToast?.('Select at least one account.');
      return;
    }
    triggerStatementHtmlDownload(statementModel, showToast);
  };

  const startInputValue = rangeKey === 'custom' ? customStart : activePeriod.startStr;
  const endInputValue = rangeKey === 'custom' ? customEnd : activePeriod.endStr;

  return (
    <BottomSheet
      theme={theme}
      title="Download Statement"
      headerIcon="file-text"
      onClose={onClose}
      onSubmit={(event) => event.preventDefault()}
    >
      {/* Time Period Selection */}
      <div className="space-y-2 w-full max-w-full min-w-0">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <span className={`text-[11px] font-display font-bold uppercase tracking-wide shrink-0 ${theme.textMuted}`}>
            Time Period
          </span>
          <span className={`text-[11px] font-semibold tabular-nums truncate min-w-0 ${theme.textSecondary}`}>
            {activePeriod.periodText}
          </span>
        </div>

        <div className="min-w-0 flex gap-1.5 overflow-x-auto touch-pan-x no-scrollbar -mx-3 px-3 -mt-2 pt-2 -mb-3 pb-4 flex-nowrap md:flex-wrap md:overflow-visible md:mx-0 md:px-0 md:mt-0 md:pt-0.5 md:mb-0 md:pb-1">
          {STATEMENT_RANGE_PRESETS.map((preset) => (
            <SelectionChip
              key={preset.id}
              theme={theme}
              active={rangeKey === preset.id}
              onClick={() => handleSelectPreset(preset.id)}
            >
              {preset.label}
            </SelectionChip>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 w-full min-w-0">
          <div className="space-y-1 min-w-0">
            <label
              htmlFor="statement-from-date"
              className={`block truncate text-[10.5px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}
            >
              From Date
            </label>
            <input
              id="statement-from-date"
              type="date"
              max={todayStr}
              value={startInputValue}
              onChange={(e) => {
                const nextStart = e.target.value;
                setCustomStart(nextStart);
                if (!endInputValue) setCustomEnd(todayStr);
                setRangeKey('custom');
              }}
              className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2.5 text-[16px] md:text-xs leading-snug font-semibold focus:outline-none ${theme.input}`}
            />
          </div>
          <div className="space-y-1 min-w-0">
            <label
              htmlFor="statement-to-date"
              className={`block truncate text-[10.5px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}
            >
              To Date
            </label>
            <input
              id="statement-to-date"
              type="date"
              max={todayStr}
              value={endInputValue}
              onChange={(e) => {
                const nextEnd = e.target.value;
                setCustomEnd(nextEnd);
                if (!startInputValue) {
                  setCustomStart(resolveStatementPeriod('month', '', '').startStr);
                }
                setRangeKey('custom');
              }}
              className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2.5 text-[16px] md:text-xs leading-snug font-semibold focus:outline-none ${theme.input}`}
            />
          </div>
        </div>
      </div>

      {/* Multi-Account Selection */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className={`text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
            Accounts ({selectedIds.length} of {accounts.length})
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                playQuickChip();
                setSelectedIds(allSelected ? [] : accounts.map((a) => a.id));
              }}
              className={`px-2.5 py-1 rounded-full text-[10.5px] font-display font-bold border tactile-press ${
                allSelected ? theme.pillActive : `${theme.pillIdle} ${theme.badgeBorder}`
              }`}
            >
              {allSelected ? 'Clear All' : 'Select All'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-[176px] overflow-y-auto custom-scroll pr-0.5">
          {accounts.map((account) => {
            const checked = selectedSet.has(account.id);
            const acctCurr = normalizeCurrencyCode(account.currency || baseHome, baseHome);
            const acctMeta = getCurrencyMeta(acctCurr);
            return (
              <button
                key={account.id}
                type="button"
                role="checkbox"
                aria-checked={checked}
                onClick={() => toggleAccount(account.id)}
                className={`p-2.5 rounded-2xl flex items-center justify-between gap-2 text-left transition-colors tactile-press ${
                  checked ? `${theme.card} border-[1.5px]` : `${theme.cardSubtle} opacity-75 hover:opacity-100`
                }`}
                style={checked ? { borderColor: theme.accentHex } : undefined}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-4 h-4 rounded-md flex items-center justify-center text-[10px] font-bold shrink-0 border ${
                      checked ? theme.pillActive : theme.pillIdle
                    }`}
                    aria-hidden="true"
                  >
                    {checked ? <Check className="w-3 h-3" strokeWidth={2.75} aria-hidden="true" /> : null}
                  </span>
                  <span
                    className="w-6 h-6 rounded-xl flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: account.color || theme.accentHex,
                      color: getContrastInkColor(account.color || theme.accentHex, theme.isDark)
                    }}
                  >
                    <AppIcon icon={account.icon || 'credit-card'} fallback="credit-card" className="w-3.5 h-3.5" />
                  </span>
                  <div className="min-w-0">
                    <p className={`text-xs font-display font-bold truncate ${theme.textPrimary}`}>
                      {account.name}
                    </p>
                    <p className={`text-[10px] font-semibold truncate ${theme.textMuted}`}>
                      {acctCurr} ·{' '}
                      <span className="tabular-nums">
                        {formatCurrencyAmount(account.balance || 0, acctCurr, {
                          minimumFractionDigits: acctMeta.decimals,
                          maximumFractionDigits: acctMeta.decimals
                        })}
                      </span>
                    </p>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Layout & Detail Options */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {selectedIds.length > 1 && (
          <div className="min-w-[180px] flex-1">
            <SegmentedControl
              theme={theme}
              variant="compact"
              soundMode="chip"
              ariaLabel="Statement multi-account layout"
              options={LAYOUT_OPTIONS}
              value={layoutMode}
              onChange={setLayoutMode}
            />
          </div>
        )}

        <button
          type="button"
          aria-pressed={includeCategories}
          onClick={() => {
            playQuickChip();
            setIncludeCategories((prev) => !prev);
          }}
          className={`px-3 py-1.5 rounded-full text-[11px] font-display font-bold flex items-center gap-1.5 border tactile-press ${
            includeCategories ? theme.pillActive : `${theme.pillIdle} ${theme.badgeBorder}`
          }`}
        >
          {includeCategories ? (
            <Check className="w-3 h-3 shrink-0" aria-hidden="true" />
          ) : (
            <Plus className="w-3 h-3 shrink-0" aria-hidden="true" />
          )}
          <span>Category Summary</span>
        </button>
      </div>

      {/* Reconciled Preview Summary */}
      <div className={`p-3 rounded-2xl space-y-2 ${theme.well}`}>
        {selectedIds.length === 0 ? (
          <p className={`text-xs font-semibold text-center py-1 ${theme.expenseText}`}>
            Select at least one account above to generate a statement.
          </p>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="min-w-0">
                <p className={`text-[11px] font-display font-bold truncate ${theme.textPrimary}`}>
                  {statementModel.title}
                </p>
                <p className={`text-[10.5px] font-medium tabular-nums ${theme.textMuted}`}>
                  {statementModel.totalMatchedCount} transaction
                  {statementModel.totalMatchedCount === 1 ? '' : 's'} · Opening &amp; Closing balances reconciled
                </p>
              </div>
              <button
                type="button"
                aria-expanded={showPreview}
                onClick={() => {
                  playQuickChip();
                  setShowPreview((prev) => !prev);
                }}
                className={`px-2.5 py-1 rounded-full text-[10.5px] font-display font-bold border shrink-0 tactile-press ${
                  showPreview ? theme.pillActive : `${theme.pillIdle} ${theme.badgeBorder}`
                }`}
              >
                {showPreview ? 'Hide Preview' : 'Preview'}
              </button>
            </div>

            <div className="space-y-1">
              {statementModel.currencyTotals.map((cur) => {
                const dec = getCurrencyMeta(cur.currency).decimals;
                return (
                  <div
                    key={cur.currency}
                    className={`flex items-center justify-between gap-2 text-[11px] font-display font-bold tabular-nums px-2.5 py-1.5 rounded-xl ${theme.listRow}`}
                  >
                    <span className={theme.textSecondary}>
                      {cur.currency} · Open{' '}
                      <span className={theme.textPrimary}>
                        {formatCurrencyAmount(cur.openingBalance, cur.currency, {
                          minimumFractionDigits: dec,
                          maximumFractionDigits: dec
                        })}
                      </span>
                    </span>
                    <span className={cur.netChange >= 0 ? theme.incomeText : theme.expenseText}>
                      {formatCurrencyAmount(cur.netChange, cur.currency, {
                        minimumFractionDigits: dec,
                        maximumFractionDigits: dec,
                        signed: true
                      })}
                    </span>
                    <span className={theme.textPrimary}>
                      Close{' '}
                      {formatCurrencyAmount(cur.closingBalance, cur.currency, {
                        minimumFractionDigits: dec,
                        maximumFractionDigits: dec
                      })}
                    </span>
                  </div>
                );
              })}
            </div>

            {showPreview && previewHtmlMarkup && (
              <div className="rounded-xl overflow-hidden border border-slate-300 bg-white max-h-[240px] overflow-y-auto shadow-inner">
                <style>{STATEMENT_PRINT_CSS}</style>
                <div className="w-full overflow-hidden">
                  <div
                    ref={(node) => {
                      if (node && node.parentElement) {
                        node.parentElement.style.height = `${Math.ceil(node.offsetHeight * 0.66)}px`;
                      }
                    }}
                    style={{
                      width: '151.515%',
                      transform: 'scale(0.66)',
                      transformOrigin: 'top left'
                    }}
                    dangerouslySetInnerHTML={{ __html: previewHtmlMarkup }}
                  />
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Statement Actions */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
        <button
          type="button"
          disabled={selectedIds.length === 0}
          onClick={handleDownloadFile}
          className={`py-2.5 px-4 rounded-full text-xs font-display font-bold flex items-center justify-center gap-1.5 border tactile-press disabled:opacity-45 ${theme.pillIdle} ${theme.badgeBorder}`}
        >
          <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
          </svg>
          <span>Download (.html)</span>
        </button>

        <button
          type="button"
          disabled={selectedIds.length === 0}
          onClick={handlePrintPdf}
          className={`py-2.5 px-4 rounded-full text-xs font-display font-bold flex items-center justify-center gap-1.5 tactile-press disabled:opacity-45 ${theme.pillActive}`}
        >
          <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6.72 13.829c-.24.03-.48.062-.72.096m.72-.096a42.415 42.415 0 0 1 10.56 0m-10.56 0L6.34 18m10.94-4.171c.24.03.48.062.72.096m-.72-.096L17.66 18m0 0 .229 2.523a1.125 1.125 0 0 1-1.12 1.227H7.231c-.662 0-1.18-.568-1.12-1.227L6.34 18m11.318 0h1.091A2.25 2.25 0 0 0 21 15.75V9.456c0-1.081-.768-2.015-1.837-2.175a48.055 48.055 0 0 0-1.913-.247M6.34 18H5.25A2.25 2.25 0 0 1 3 15.75V9.456c0-1.081.768-2.015 1.837-2.175a48.041 48.041 0 0 1 1.913-.247m10.5 0a48.536 48.536 0 0 0-10.5 0m10.5 0V3.375c0-.621-.504-1.125-1.125-1.125h-8.25c-.621 0-1.125.504-1.125 1.125v3.659M18 10.5h.008v.008H18V10.5Zm-3 0h.008v.008H15V10.5Z" />
          </svg>
          <span>Print / Save PDF</span>
        </button>
      </div>
    </BottomSheet>
  );
}
