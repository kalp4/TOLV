import React, { useState } from 'react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  Handshake,
  RotateCw
} from 'lucide-react';
import { ACCOUNT_COLORS, ACCOUNT_TYPES, CHART_COLORS } from '../constants';
import { useLedgerState, useUiState, useWorkspaceActions } from '../hooks/useWorkspace';
import {
  convertCurrencyAmount,
  DEFAULT_RATES_USD,
  formatCurrencyAmount,
  getCurrencyMeta,
  normalizeCurrencyCode,
  roundForCurrency
} from '../currencies';
import {
  computeClearedMyShare,
  computeSplitShareFromPreset,
  findMatchingCategoryObj,
  formatDayGroupLabel,
  getCategoryAccentColor,
  getTransferReceiveAmount,
  isSettlementTx,
  isSplitExpense,
  parseNoteTags,
  roundMoney
} from '../analytics';
import { playQuickChip } from '../sounds';
import { AppIcon, CurrencyBadge } from './AppIcon';
import {
  BottomSheet,
  ColorSwatchPicker,
  CurrencyPicker,
  IconPicker,
  ProgressBar,
  SegmentedControl,
  SelectionChip,
  SplitSharePicker
} from './Controls';

function getCurrencyStep(decimals) {
  return decimals === 0 ? '1' : decimals === 3 ? '0.001' : '0.01';
}

function formatLocalDateInput(isoTimestamp) {
  const date = isoTimestamp ? new Date(isoTimestamp) : new Date();
  const valid = !isNaN(date.getTime()) ? date : new Date();
  return [
    valid.getFullYear(),
    String(valid.getMonth() + 1).padStart(2, '0'),
    String(valid.getDate()).padStart(2, '0')
  ].join('-');
}

export function AccountModal(props = {}) {
  const wsUi = useUiState();
  const wsLedger = useLedgerState();
  const wsActions = useWorkspaceActions();

  const theme = props.theme ?? wsUi?.theme;
  const account = props.account !== undefined ? props.account : wsUi?.accountDraft?.account || null;
  const homeCurrency = props.homeCurrency ?? wsLedger?.homeCurrency ?? 'INR';
  const extraCurrencyCodes =
    props.extraCurrencyCodes ?? Object.keys(wsLedger?.fxRates || {});
  const pendingDeleteId = props.pendingDeleteId ?? wsUi?.pendingDeleteId;
  const busy = props.busy ?? false;
  const onSave = props.onSave ?? wsActions?.saveAccount;
  const onDelete =
    props.onDelete ??
    ((id) => wsActions?.confirmOrRunDelete(id, () => wsActions?.deleteAccount(id)));
  const onClose = props.onClose ?? wsActions?.closeAccountModal;
  const isEditing = Boolean(account?.id);
  const initialBalance = Number(account?.balance || 0);
  const [name, setName] = useState(account?.name || '');
  const [accountType, setAccountType] = useState(account?.type || 'UPI / Wallet');
  const [currency, setCurrency] = useState(() => normalizeCurrencyCode(account?.currency || homeCurrency, 'INR'));
  const [balanceInput, setBalanceInput] = useState(isEditing ? String(account.balance ?? 0) : '');
  const [balanceError, setBalanceError] = useState('');
  const [color, setColor] = useState(account?.color || ACCOUNT_COLORS[0]);
  const [icon, setIcon] = useState(account?.icon || 'credit-card');

  const typeOptions = ACCOUNT_TYPES.includes(accountType)
    ? ACCOUNT_TYPES
    : [accountType, ...ACCOUNT_TYPES].filter(Boolean);
  const activeCurrencyMeta = getCurrencyMeta(currency);

  const parseCleanBalance = (raw) => {
    const rawStr = String(raw ?? '').trim();
    if (!rawStr) return isEditing ? NaN : 0;
    const cleaned = rawStr.replace(/[,\s]/g, '').replace(activeCurrencyMeta.symbol, '');
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) return NaN;
    const numeric = Number(cleaned);
    return Number.isFinite(numeric) ? roundForCurrency(numeric, currency) : NaN;
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    if (!name.trim()) return;
    const parsedBalance = parseCleanBalance(balanceInput);
    if (!Number.isFinite(parsedBalance)) {
      setBalanceError('Enter a valid balance amount (use 0 for zero).');
      return;
    }
    setBalanceError('');
    const fields = { name: name.trim(), type: accountType, currency, color, icon: icon || 'credit-card' };
    const inputModified = balanceInput.trim() !== String(account?.balance ?? 0);
    // Preserve concurrent balance mutations when only metadata (name/color/icon) changes.
    if (!isEditing || parsedBalance !== initialBalance || (inputModified && parsedBalance !== Number(account?.balance ?? 0))) {
      fields.balance = parsedBalance;
    }
    onSave(fields, account?.id || null);
  };

  return (
    <BottomSheet
      theme={theme}
      title={isEditing ? 'Edit Account' : 'New Account'}
      headerIcon={icon || 'credit-card'}
      headerIconBg={color}
      onClose={onClose}
      busy={busy}
      onSubmit={handleSubmit}
    >
      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-2.5">
        <div className="space-y-1 min-w-0">
          <label className={`block truncate text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
            Account Name
          </label>
          <input
            type="text"
            placeholder="e.g. UPI, Cash"
            value={name}
            onChange={(e) => setName(e.target.value)}
            pattern=".*\S.*"
            title="Enter a non-empty account name"
            className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2.5 text-[16px] leading-snug font-semibold focus:outline-none ${theme.input}`}
            required
          />
        </div>
        <div className="space-y-1 min-w-0">
          <label className={`block truncate text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
            Balance ({activeCurrencyMeta.symbol})
          </label>
          <input
            type="text"
            inputMode="decimal"
            aria-label={`Balance (${activeCurrencyMeta.symbol})`}
            aria-invalid={Boolean(balanceError)}
            placeholder={activeCurrencyMeta.decimals === 0 ? '0' : activeCurrencyMeta.decimals === 3 ? '0.000' : '0.00'}
            value={balanceInput}
            onChange={(e) => {
              setBalanceInput(e.target.value);
              if (balanceError) setBalanceError('');
            }}
            className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2.5 text-[16px] leading-snug font-semibold tabular-nums focus:outline-none ${theme.input}`}
          />
          {balanceError && (
            <p role="alert" className={`text-[11px] font-semibold leading-snug ${theme.expenseText}`}>
              {balanceError}
            </p>
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className={`text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
            Currency
          </label>
          <span className={`inline-flex items-center gap-1.5 text-[10.5px] font-display font-bold truncate ${theme.textSecondary}`}>
            <CurrencyBadge
              code={activeCurrencyMeta.code}
              symbol={activeCurrencyMeta.symbol}
              variant="symbol"
              size="xs"
              theme={theme}
            />
            <span className="truncate">{activeCurrencyMeta.name}</span>
          </span>
        </div>
        <CurrencyPicker
          theme={theme}
          value={currency}
          onChange={setCurrency}
          quickCodes={[homeCurrency]}
          extraCodes={extraCurrencyCodes}
          showSymbolOnChips
        />
      </div>

      <div className="space-y-1.5">
        <label className={`text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
          Account Type
        </label>
        <div className="w-full max-w-full min-w-0 flex gap-1.5 overflow-x-auto no-scrollbar px-0.5 pb-2 pt-0.5">
          {typeOptions.map((option) => (
            <SelectionChip
              key={option}
              theme={theme}
              active={accountType === option}
              onClick={() => {
                playQuickChip();
                setAccountType(option);
              }}
            >
              {option}
            </SelectionChip>
          ))}
        </div>
      </div>

      <ColorSwatchPicker theme={theme} colors={ACCOUNT_COLORS} value={color} onChange={setColor} />
      <IconPicker selectedIcon={icon} onSelectIcon={setIcon} theme={theme} defaultGroup="Money" />

      <div
        style={{ backgroundColor: 'var(--v-surface)' }}
        className={`sticky -bottom-5 z-20 -mx-5 px-5 pt-3 pb-5 flex items-center gap-2 border-t border-dashed ${theme.divider}`}
      >
        {isEditing && (
          <button
            type="button"
            onClick={() => onDelete(account.id)}
            className={`px-4 py-3 rounded-full text-xs font-display font-bold tactile-press ${
              pendingDeleteId === account.id ? theme.dangerBtn : theme.dangerSoftBtn
            }`}
          >
            {pendingDeleteId === account.id ? 'Confirm Delete' : 'Delete'}
          </button>
        )}
        <button
          type="submit"
          className={`flex-1 py-3 rounded-full text-xs font-display font-bold tactile-press ${theme.primaryBtnExpense}`}
        >
          {busy ? 'Saving…' : isEditing ? 'Save Changes' : 'Create Account'}
        </button>
      </div>
    </BottomSheet>
  );
}

export function CategoryModal(props = {}) {
  const wsUi = useUiState();
  const wsLedger = useLedgerState();
  const wsActions = useWorkspaceActions();

  const theme = props.theme ?? wsUi?.theme;
  const homeCurrency = props.homeCurrency ?? wsLedger?.homeCurrency ?? 'INR';
  const category =
    props.category !== undefined ? props.category : wsUi?.categoryDraft?.category || null;
  const defaultType =
    props.defaultType ?? wsUi?.categoryDraft?.defaultType ?? 'expense';
  const pendingDeleteId = props.pendingDeleteId ?? wsUi?.pendingDeleteId;
  const busy = props.busy ?? false;
  const onSave = props.onSave ?? wsActions?.saveCategory;
  const onDelete =
    props.onDelete ??
    ((id) => wsActions?.confirmOrRunDelete(id, () => wsActions?.deleteCategory(id)));
  const onClose = props.onClose ?? wsActions?.closeCategoryModal;
  const isEditing = Boolean(category?.id);
  const [name, setName] = useState(category?.name || '');
  const [type, setType] = useState(category?.type || defaultType);
  const [icon, setIcon] = useState(category?.icon || 'utensils');
  const [color, setColor] = useState(
    isEditing ? getCategoryAccentColor(category) : CHART_COLORS[0]
  );
  const [budgetInput, setBudgetInput] = useState(
    category?.monthly_budget ? String(category.monthly_budget) : ''
  );

  const handleSubmit = (event) => {
    event.preventDefault();
    if (!name.trim()) return;
    onSave(
      {
        name: name.trim(),
        type,
        icon: icon || 'utensils',
        color: color || CHART_COLORS[0],
        monthly_budget:
          Number(budgetInput) > 0
            ? roundMoney(budgetInput, getCurrencyMeta(homeCurrency).decimals)
            : null
      },
      category?.id || null
    );
  };

  return (
    <BottomSheet
      theme={theme}
      title={isEditing ? 'Edit Category' : 'New Category'}
      headerIcon={icon || 'utensils'}
      headerIconBg={color || theme.accentHex}
      onClose={onClose}
      busy={busy}
      onSubmit={handleSubmit}
    >
      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-2.5">
        <div className="space-y-1 min-w-0">
          <label className={`block truncate text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
            Category Name
          </label>
          <input
            type="text"
            placeholder="e.g. Dining Out"
            value={name}
            onChange={(e) => setName(e.target.value)}
            pattern=".*\S.*"
            title="Enter a non-empty category name"
            className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2.5 text-[16px] leading-snug font-semibold focus:outline-none ${theme.input}`}
            required
          />
        </div>
        <div className="space-y-1 min-w-0">
          <label className={`block truncate text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
            Monthly Limit
          </label>
          <input
            type="number"
            min="0"
            step="0.01"
            placeholder="No limit"
            value={budgetInput}
            onChange={(e) => setBudgetInput(e.target.value)}
            className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2.5 text-[16px] leading-snug font-semibold tabular-nums focus:outline-none ${theme.input}`}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <label className={`text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
          Category Type
        </label>
        <SegmentedControl
          theme={theme}
          ariaLabel="Category type"
          soundMode="chip"
          value={type}
          onChange={setType}
          options={[
            {
              id: 'expense',
              ariaLabel: 'Expense',
              label: (
                <span className="inline-flex items-center gap-1">
                  <ArrowUpRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Expense</span>
                </span>
              )
            },
            {
              id: 'income',
              ariaLabel: 'Income',
              label: (
                <span className="inline-flex items-center gap-1">
                  <ArrowDownLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Income</span>
                </span>
              )
            }
          ]}
        />
      </div>

      <ColorSwatchPicker theme={theme} colors={CHART_COLORS} value={color || CHART_COLORS[0]} onChange={setColor} />
      <IconPicker selectedIcon={icon} onSelectIcon={setIcon} theme={theme} defaultGroup="All" />

      <div className="flex items-center gap-2 pt-1">
        {isEditing && onDelete && (
          <button
            type="button"
            onClick={() => onDelete(category.id)}
            className={`px-4 py-3 rounded-full text-xs font-display font-bold tactile-press ${
              pendingDeleteId === category.id ? theme.dangerBtn : theme.dangerSoftBtn
            }`}
          >
            {pendingDeleteId === category.id ? 'Confirm Delete' : 'Delete'}
          </button>
        )}
        <button
          type="submit"
          className={`flex-1 py-3 rounded-full text-xs font-display font-bold tactile-press ${theme.primaryBtnExpense}`}
        >
          {busy ? 'Saving…' : isEditing ? 'Update Category' : 'Save Category'}
        </button>
      </div>
    </BottomSheet>
  );
}

function deriveInitialSplitState(transaction, decimals = 2) {
  const splitWith = parseNoteTags(transaction?.note).splitWith || '';
  if (!isSplitExpense(transaction)) {
    return { enabled: false, mode: 'fraction', divisor: 2, isCustomN: false, customShare: '', splitWith: '' };
  }
  const total = Number(transaction.amount) || 0;
  const share = Number(transaction.my_share);
  if (share === 0) {
    return { enabled: true, mode: 'owed', divisor: 2, isCustomN: false, customShare: '0', splitWith };
  }
  for (let n = 2; n <= 12; n++) {
    if (roundMoney(total / n, decimals) === roundMoney(share, decimals)) {
      return { enabled: true, mode: 'fraction', divisor: n, isCustomN: n > 4, customShare: String(share), splitWith };
    }
  }
  return { enabled: true, mode: 'custom', divisor: 2, isCustomN: false, customShare: String(share), splitWith };
}

export function TransactionModal(props = {}) {
  const wsUi = useUiState();
  const wsLedger = useLedgerState();
  const wsActions = useWorkspaceActions();

  const theme = props.theme ?? wsUi?.theme;
  const transaction = props.transaction ?? wsUi?.editingTransaction;
  const homeCurrency = props.homeCurrency ?? wsLedger?.homeCurrency ?? 'INR';
  const fxRates = props.fxRates ?? wsLedger?.fxRates ?? null;
  const currencySymbol = props.currencySymbol ?? wsLedger?.currencySymbol;
  const wallets = props.wallets ?? wsLedger?.accounts ?? [];
  const categories = props.categories ?? wsLedger?.categories ?? [];
  const splitSummary = props.splitSummary ?? wsLedger?.splitSummary;
  const allTransactions = props.allTransactions ?? wsLedger?.transactions ?? [];
  const pendingDeleteId = props.pendingDeleteId ?? wsUi?.pendingDeleteId;
  const busy = props.busy ?? false;
  const onSave = props.onSave ?? wsActions?.saveEditedTransaction;
  const onRecordSettlement = props.onRecordSettlement ?? wsActions?.recordSettlement;
  const onClearSplit = props.onClearSplit ?? wsActions?.clearSingleSplit;
  const onSelectTransaction =
    props.onSelectTransaction ?? wsActions?.selectEditingTransaction;
  const onDelete =
    props.onDelete ??
    ((id) => wsActions?.confirmOrRunDelete(id, () => wsActions?.deleteTransaction(id)));
  const onClose = props.onClose ?? wsActions?.closeEditTransactionModal;
  const isSettlement = isSettlementTx(transaction);
  const parentSplitTx = isSettlement
    ? allTransactions.find((item) => item.id === transaction.split_parent_id) || null
    : null;
  const parentSplitCurrency = parentSplitTx
    ? normalizeCurrencyCode(
        parentSplitTx.currency || wallets.find((w) => w.id === parentSplitTx.wallet_id)?.currency || homeCurrency,
        homeCurrency
      )
    : null;
  const settlementMatchedWallets =
    isSettlement && parentSplitCurrency
      ? wallets.filter((w) => normalizeCurrencyCode(w.currency || homeCurrency, homeCurrency) === parentSplitCurrency)
      : wallets;
  const visibleSourceWallets = settlementMatchedWallets.length > 0 ? settlementMatchedWallets : wallets;
  const existingSplitInfo =
    transaction.type === 'expense' ? splitSummary?.splitInfoById?.get(transaction.id) || null : null;
  const existingSettledAmount = existingSplitInfo?.settledAmount || 0;

  const { cleanNote, tagCategoryName } = parseNoteTags(transaction.note);
  const resolvedCategory =
    (tagCategoryName && findMatchingCategoryObj(tagCategoryName, categories)) ||
    categories.find((c) => c.id === transaction.category_id);

  const [amountInput, setAmountInput] = useState(String(transaction.amount ?? ''));
  const [dateInput, setDateInput] = useState(() => formatLocalDateInput(transaction.created_at));
  const [noteInput, setNoteInput] = useState(cleanNote || '');
  const [walletId, setWalletId] = useState(transaction.wallet_id || wallets[0]?.id || '');
  const [toWalletId, setToWalletId] = useState(
    transaction.to_wallet_id || wallets.find((w) => w.id !== (transaction.wallet_id || wallets[0]?.id))?.id || ''
  );
  const [receiveInput, setReceiveInput] = useState(() =>
    transaction.type === 'transfer' ? String(getTransferReceiveAmount(transaction) || '') : ''
  );
  const [receiveTouched, setReceiveTouched] = useState(() => transaction.type === 'transfer');
  const [categoryId, setCategoryId] = useState(resolvedCategory?.id || transaction.category_id || '');
  const initialTxCurrency = normalizeCurrencyCode(
    transaction?.currency || wallets.find((w) => w.id === transaction?.wallet_id)?.currency || homeCurrency,
    homeCurrency
  );
  const initialTxDecimals = getCurrencyMeta(initialTxCurrency).decimals;
  const [splitState, setSplitState] = useState(() =>
    deriveInitialSplitState(transaction, initialTxDecimals)
  );
  const [showSettleBox, setShowSettleBox] = useState(false);
  const [settleWalletId, setSettleWalletId] = useState(transaction.wallet_id || wallets[0]?.id || '');
  const [settleAmount, setSettleAmount] = useState(() =>
    existingSplitInfo?.pendingOwed > 0 ? String(existingSplitInfo.pendingOwed) : ''
  );
  const [settleDate, setSettleDate] = useState(() => formatLocalDateInput(null));

  const splitSig = `${transaction.id}:${transaction.my_share ?? ''}:${transaction.amount ?? ''}:${transaction.note ?? ''}:${initialTxDecimals}`;
  const [prevSplitSig, setPrevSplitSig] = useState(splitSig);
  if (splitSig !== prevSplitSig) {
    setPrevSplitSig(splitSig);
    setSplitState(deriveInitialSplitState(transaction, initialTxDecimals));
  }

  const sourceWallet = wallets.find((w) => w.id === walletId) || null;
  const destWallet = wallets.find((w) => w.id === toWalletId) || null;
  const sourceCurrency = normalizeCurrencyCode(
    sourceWallet?.currency || transaction.currency || homeCurrency,
    normalizeCurrencyCode(homeCurrency, 'INR')
  );
  const destCurrency = normalizeCurrencyCode(destWallet?.currency || homeCurrency, sourceCurrency);
  const sourceMeta = getCurrencyMeta(sourceCurrency);
  const destMeta = getCurrencyMeta(destCurrency);
  const activeSymbol = sourceMeta.symbol || currencySymbol || '₹';
  const isCrossCurrencyTransfer =
    transaction.type === 'transfer' && Boolean(destWallet) && sourceCurrency !== destCurrency;
  const effectiveRates = fxRates || DEFAULT_RATES_USD;

  const matchingCategories = categories.filter((c) => c.type === transaction.type);
  const selectedCategoryIdx = matchingCategories.findIndex((c) => c.id === categoryId);
  const selectedCategory = selectedCategoryIdx >= 0 ? matchingCategories[selectedCategoryIdx] : null;
  const headerIcon =
    transaction.type === 'transfer'
      ? 'arrow-left-right'
      : isSettlement
      ? 'handshake'
      : selectedCategory?.icon || (transaction.type === 'income' ? 'arrow-down-left' : 'arrow-up-right');
  const headerIconBg =
    transaction.type === 'transfer'
      ? theme.transferHex
      : isSettlement
      ? theme.infoHex
      : transaction.type === 'income'
      ? theme.incomeHex
      : getCategoryAccentColor(selectedCategory, Math.max(0, selectedCategoryIdx));
  const modalTitle = isSettlement ? 'Edit Payback' : `Edit ${transaction.type}`;
  const parsedAmount = roundForCurrency(parseFloat(amountInput) || 0, sourceCurrency);
  const todayDateStr = formatLocalDateInput(null);

  const recalcReceiveIfNeeded = (nextAmountStr, nextFromCode, nextToCode) => {
    const num = parseFloat(nextAmountStr) || 0;
    if (nextFromCode !== nextToCode && !receiveTouched && num > 0) {
      setReceiveInput(String(convertCurrencyAmount(num, nextFromCode, nextToCode, effectiveRates)));
    }
  };

  const selectSourceAccount = (nextId) => {
    playQuickChip();
    let nextDestId = toWalletId;
    if (transaction.type === 'transfer' && nextId === toWalletId) {
      nextDestId = walletId;
      setToWalletId(walletId);
    }
    setWalletId(nextId);
    const nextSrcCurr = normalizeCurrencyCode(wallets.find((w) => w.id === nextId)?.currency || homeCurrency, 'INR');
    const nextDestCurr = normalizeCurrencyCode(wallets.find((w) => w.id === nextDestId)?.currency || homeCurrency, nextSrcCurr);
    if (nextSrcCurr !== nextDestCurr && parsedAmount > 0) {
      setReceiveTouched(false);
      setReceiveInput(String(convertCurrencyAmount(parsedAmount, nextSrcCurr, nextDestCurr, effectiveRates)));
    }
  };

  const swapTransferAccounts = () => {
    if (!walletId || !toWalletId || walletId === toWalletId) return;
    playQuickChip();
    const prevSource = walletId;
    setWalletId(toWalletId);
    setToWalletId(prevSource);
    const nextSrcCurr = normalizeCurrencyCode(wallets.find((w) => w.id === toWalletId)?.currency || homeCurrency, 'INR');
    const nextDestCurr = normalizeCurrencyCode(wallets.find((w) => w.id === prevSource)?.currency || homeCurrency, nextSrcCurr);
    if (nextSrcCurr !== nextDestCurr && parsedAmount > 0) {
      setReceiveTouched(false);
      setReceiveInput(String(convertCurrencyAmount(parsedAmount, nextSrcCurr, nextDestCurr, effectiveRates)));
    }
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    let nextMyShare = null;
    if (transaction.type === 'expense' && splitState.enabled) {
      const splitResult = computeSplitShareFromPreset(parsedAmount, splitState, sourceCurrency);
      nextMyShare = splitResult.invalid ? NaN : splitResult.myShare;
    }

    onSave(transaction, {
      amount: amountInput,
      date: dateInput,
      note: noteInput,
      walletId,
      toWalletId,
      receiveAmount: isCrossCurrencyTransfer ? receiveInput : null,
      categoryId,
      myShare: nextMyShare,
      splitWith: transaction.type === 'expense' && splitState.enabled ? splitState.splitWith || '' : ''
    });
  };

  const handleConfirmSettle = async (clearRemaining = false) => {
    if (!onRecordSettlement) return;
    const saved = await onRecordSettlement(transaction, {
      amount: settleAmount,
      walletId: settleWalletId,
      date: settleDate,
      clearRemaining
    });
    if (saved) setShowSettleBox(false);
  };

  const handleClearSplit = async () => {
    if (!onClearSplit) return;
    const cleared = await onClearSplit(transaction);
    if (cleared) setShowSettleBox(false);
  };

  const settleWallet = wallets.find((w) => w.id === settleWalletId) || sourceWallet;
  const settleCurrency = normalizeCurrencyCode(settleWallet?.currency || sourceCurrency, sourceCurrency);
  const matchingSettleWallets = wallets.filter(
    (w) => normalizeCurrencyCode(w.currency || homeCurrency, sourceCurrency) === sourceCurrency
  );
  const settleWalletChoices = matchingSettleWallets.length > 0 ? matchingSettleWallets : wallets;
  const showWalletCurrencies = new Set(wallets.map((w) => normalizeCurrencyCode(w.currency || homeCurrency, 'INR'))).size > 1;
  const pendingSplitOwed = existingSplitInfo?.pendingOwed || 0;
  const clearedDirectPreview =
    pendingSplitOwed > 0
      ? computeClearedMyShare(transaction, existingSettledAmount, sourceCurrency)
      : null;
  const parsedSettleAmt = roundForCurrency(parseFloat(settleAmount) || 0, sourceCurrency);
  const remainingAfterSettle = roundForCurrency(Math.max(0, pendingSplitOwed - parsedSettleAmt), sourceCurrency);
  const isPartialSettle = parsedSettleAmt > 0 && parsedSettleAmt < pendingSplitOwed && remainingAfterSettle > 0;
  const clearedAfterSettle = isPartialSettle
    ? computeClearedMyShare(transaction, existingSettledAmount + parsedSettleAmt, sourceCurrency)
    : null;

  return (
    <BottomSheet
      theme={theme}
      title={modalTitle}
      headerIcon={headerIcon}
      headerIconBg={headerIconBg}
      capitalizeTitle={!isSettlement}
      onClose={onClose}
      busy={busy}
      onSubmit={handleSubmit}
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div className="space-y-1 min-w-0">
          <label className={`block truncate text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
            Amount ({activeSymbol}{showWalletCurrencies ? ` ${sourceMeta.code}` : ''})
          </label>
          <input
            type="number"
            step={getCurrencyStep(sourceMeta.decimals)}
            min={getCurrencyStep(sourceMeta.decimals)}
            value={amountInput}
            onChange={(e) => {
              setAmountInput(e.target.value);
              if (transaction.type === 'transfer') {
                recalcReceiveIfNeeded(e.target.value, sourceCurrency, destCurrency);
              }
            }}
            className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2.5 text-[16px] leading-snug font-display font-bold tabular-nums focus:outline-none ${theme.input}`}
            required
          />
        </div>
        <div className="space-y-1 min-w-0">
          <label className={`block truncate text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
            Date
          </label>
          <input
            type="date"
            max={dateInput > todayDateStr ? dateInput : todayDateStr}
            value={dateInput}
            onChange={(e) => setDateInput(e.target.value)}
            className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2.5 text-[16px] leading-snug font-sans font-semibold focus:outline-none ${theme.input}`}
            required
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label className={`text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
            {transaction.type === 'transfer' ? 'From Account' : isSettlement ? 'Received Into' : 'Account'}
          </label>
          {transaction.type === 'transfer' && wallets.length > 1 && (
            <button
              type="button"
              onClick={swapTransferAccounts}
              className={`inline-flex items-center gap-1 text-[11px] font-display font-bold tactile-press ${theme.transferText}`}
            >
              <ArrowLeftRight className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Swap</span>
            </button>
          )}
        </div>
        <div className="w-full max-w-full min-w-0 flex gap-1.5 overflow-x-auto no-scrollbar px-0.5 pb-2 pt-0.5">
          {visibleSourceWallets.map((w, index) => (
            <SelectionChip
              key={w.id}
              theme={theme}
              active={walletId === w.id}
              accentColor={w.color || ACCOUNT_COLORS[index % ACCOUNT_COLORS.length]}
              onClick={() => selectSourceAccount(w.id)}
            >
              <AppIcon icon={w.icon} fallback="credit-card" className="w-3.5 h-3.5" />
              <span>{w.name}</span>
              {showWalletCurrencies && (
                <span className="text-[10px] opacity-75">{normalizeCurrencyCode(w.currency || homeCurrency, 'INR')}</span>
              )}
            </SelectionChip>
          ))}
        </div>
      </div>

      {isSettlement ? (
        <div className={`p-3 rounded-2xl flex items-center justify-between gap-2 text-xs ${theme.cardSubtle}`}>
          <div className="min-w-0">
            <p className={`text-[10.5px] font-display font-bold uppercase ${theme.textMuted}`}>Linked Split Expense</p>
            <p className={`font-display font-bold truncate ${theme.textPrimary}`}>
              {parentSplitTx
                ? `${parseNoteTags(parentSplitTx.note).cleanNote || 'Split expense'} · ${formatCurrencyAmount(
                    parentSplitTx.amount || 0,
                    normalizeCurrencyCode(
                      wallets.find((w) => w.id === parentSplitTx.wallet_id)?.currency || homeCurrency,
                      sourceCurrency
                    )
                  )}`
                : 'Original split removed'}
            </p>
          </div>
          {parentSplitTx && onSelectTransaction && (
            <button
              type="button"
              onClick={() => {
                playQuickChip();
                onSelectTransaction(parentSplitTx);
              }}
              className={`px-3 py-1 rounded-full text-[11px] font-display font-bold shrink-0 tactile-press ${theme.pillIdle}`}
            >
              View Split
            </button>
          )}
        </div>
      ) : transaction.type === 'transfer' ? (
        <div className="space-y-2">
          <div className="space-y-1.5">
            <label className={`text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
              To Account
            </label>
            <div className="w-full max-w-full min-w-0 flex gap-1.5 overflow-x-auto no-scrollbar px-0.5 pb-2 pt-0.5">
              {wallets
                .filter((w) => w.id !== walletId)
                .map((w) => {
                  const wCurr = normalizeCurrencyCode(w.currency || homeCurrency, sourceCurrency);
                  return (
                    <SelectionChip
                      key={w.id}
                      theme={theme}
                      active={toWalletId === w.id}
                      onClick={() => {
                        playQuickChip();
                        setToWalletId(w.id);
                        if (wCurr !== sourceCurrency && parsedAmount > 0) {
                          setReceiveTouched(false);
                          setReceiveInput(String(convertCurrencyAmount(parsedAmount, sourceCurrency, wCurr, effectiveRates)));
                        }
                      }}
                    >
                      <ArrowRight className="w-3 h-3 shrink-0 opacity-75" aria-hidden="true" />
                      <AppIcon icon={w.icon} fallback="credit-card" className="w-3.5 h-3.5" />
                      <span>{w.name}</span>
                      {showWalletCurrencies && <span className="text-[10px] opacity-75">{wCurr}</span>}
                    </SelectionChip>
                  );
                })}
            </div>
          </div>

          {isCrossCurrencyTransfer && (
            <div className={`p-3 rounded-2xl space-y-1.5 ${theme.cardSubtle}`}>
              <div className="flex items-center justify-between gap-2">
                <label className={`min-w-0 truncate text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
                  Receive Amount ({destMeta.symbol} {destMeta.code})
                </label>
                <button
                  type="button"
                  onClick={() => {
                    playQuickChip();
                    setReceiveTouched(false);
                    setReceiveInput(String(convertCurrencyAmount(parsedAmount, sourceCurrency, destCurrency, effectiveRates)));
                  }}
                  className={`inline-flex items-center gap-1 shrink-0 whitespace-nowrap text-[10.5px] font-display font-bold tactile-press ${theme.textAccent}`}
                >
                  <RotateCw className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>Use live rate</span>
                </button>
              </div>
              <input
                type="number"
                step={getCurrencyStep(destMeta.decimals)}
                min={getCurrencyStep(destMeta.decimals)}
                value={receiveInput}
                onChange={(e) => {
                  setReceiveTouched(true);
                  setReceiveInput(e.target.value);
                }}
                className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2 text-[16px] leading-snug font-display font-bold tabular-nums focus:outline-none ${theme.input}`}
                required
              />
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-1.5">
          <label className={`text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
            Category
          </label>
          <div className="w-full max-w-full min-w-0 flex gap-1.5 overflow-x-auto no-scrollbar px-0.5 pb-2 pt-0.5">
            <SelectionChip
              theme={theme}
              active={!selectedCategory}
              onClick={() => {
                playQuickChip();
                setCategoryId('');
              }}
            >
              Uncategorized
            </SelectionChip>
            {matchingCategories.map((c, index) => (
              <SelectionChip
                key={c.id}
                theme={theme}
                active={categoryId === c.id}
                accentColor={getCategoryAccentColor(c, index)}
                onClick={() => {
                  playQuickChip();
                  setCategoryId(c.id);
                }}
              >
                <AppIcon icon={c.icon} fallback="circle-dollar-sign" className="w-3.5 h-3.5" />
                <span>{c.name}</span>
              </SelectionChip>
            ))}
          </div>
        </div>
      )}

      {transaction.type === 'expense' && (
        <div className={`p-3 rounded-2xl space-y-2 ${theme.cardSubtle}`}>
          <div className="flex items-center justify-between gap-2">
            <span className={`min-w-0 truncate text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
              Split &amp; Reimburse
            </span>
            <button
              type="button"
              aria-pressed={splitState.enabled}
              disabled={existingSettledAmount > 0 && splitState.enabled}
              onClick={() => {
                playQuickChip();
                setSplitState((prev) => ({ ...prev, enabled: !prev.enabled }));
              }}
              className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-display font-bold inline-flex items-center gap-1 tactile-press ${
                splitState.enabled ? `${theme.transferBadge} border ${theme.badgeBorder}` : theme.pillIdle
              } ${existingSettledAmount > 0 && splitState.enabled ? 'opacity-70 cursor-not-allowed' : ''}`}
            >
              <Handshake className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{splitState.enabled ? 'Split On' : 'Split'}</span>
            </button>
          </div>

          {splitState.enabled && (
            <SplitSharePicker
              theme={theme}
              totalAmount={parsedAmount}
              currencySymbol={activeSymbol}
              currencyCode={sourceCurrency}
              decimals={sourceMeta.decimals}
              splitState={splitState}
              onChange={setSplitState}
              settledFloor={existingSettledAmount}
              splitPeople={splitSummary?.knownSplitPeople || []}
            />
          )}

          {existingSplitInfo && (
            <div className={`pt-2 border-t border-dashed space-y-2 ${theme.divider}`}>
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] font-display font-bold">
                <span className={theme.textSecondary}>
                  Settled {formatCurrencyAmount(existingSplitInfo.settledAmount, sourceCurrency)} /{' '}
                  {formatCurrencyAmount(existingSplitInfo.originalOwed, sourceCurrency)}
                </span>
                <span className={existingSplitInfo.pendingOwed > 0 ? theme.transferText : theme.incomeText}>
                  {existingSplitInfo.pendingOwed > 0 ? (
                    `${formatCurrencyAmount(existingSplitInfo.pendingOwed, sourceCurrency)} pending`
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <Check className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span>Settled</span>
                    </span>
                  )}
                </span>
              </div>

              <ProgressBar
                theme={theme}
                heightClass="h-2"
                fillColor={existingSplitInfo.pendingOwed > 0 ? theme.transferHex : theme.incomeHex}
                percentage={
                  existingSplitInfo.originalOwed > 0
                    ? Math.round((existingSplitInfo.settledAmount / existingSplitInfo.originalOwed) * 100)
                    : 100
                }
              />

              {existingSplitInfo.settlements.length > 0 && (
                <div className="space-y-1">
                  {existingSplitInfo.settlements.map((item) => {
                    const acct = wallets.find((w) => w.id === item.wallet_id);
                    const acctCurr = normalizeCurrencyCode(acct?.currency || sourceCurrency, sourceCurrency);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onSelectTransaction?.(item)}
                        className={`w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between text-[11px] font-semibold tactile-press ${theme.listRow}`}
                      >
                        <span className={`inline-flex items-center gap-1 min-w-0 truncate ${theme.textSecondary}`}>
                          <span className="truncate">{formatDayGroupLabel(item.created_at)} ·</span>
                          <AppIcon icon={acct?.icon} fallback="credit-card" className="w-3 h-3" />
                          <span className="truncate">{acct?.name || 'Account'}</span>
                        </span>
                        <span className={`inline-flex items-center gap-1 font-display font-bold tabular-nums shrink-0 ${theme.incomeText}`}>
                          <span>+{formatCurrencyAmount(item.amount || 0, acctCurr, { signed: false })}</span>
                          <ChevronRight className="w-3.5 h-3.5 opacity-70 shrink-0" aria-hidden="true" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {existingSplitInfo.pendingOwed > 0 &&
                (!showSettleBox ? (
                  <div className="space-y-1.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          playQuickChip();
                          setSettleAmount(String(existingSplitInfo.pendingOwed));
                          setSettleWalletId(transaction.wallet_id || settleWalletChoices[0]?.id || wallets[0]?.id || '');
                          setSettleDate(formatLocalDateInput(null));
                          setShowSettleBox(true);
                        }}
                        className={`py-2 px-3 rounded-full text-xs font-display font-bold inline-flex items-center justify-center gap-1 truncate tactile-press ${theme.primaryBtnIncome}`}
                      >
                        <Handshake className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">Settle {formatCurrencyAmount(existingSplitInfo.pendingOwed, sourceCurrency)}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!onClearSplit}
                        onClick={handleClearSplit}
                        className={`py-2 px-3 rounded-full text-xs font-display font-bold inline-flex items-center justify-center gap-1 truncate border tactile-press ${theme.pillIdle}`}
                      >
                        <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">Clear {formatCurrencyAmount(existingSplitInfo.pendingOwed, sourceCurrency)}</span>
                      </button>
                    </div>
                    {clearedDirectPreview && (
                      <p className={`text-[10.5px] font-medium text-center leading-snug ${theme.textMuted}`}>
                        Clear marks settled &amp; adds{' '}
                        <span className={`font-display font-bold tabular-nums ${theme.textSecondary}`}>
                          {formatCurrencyAmount(clearedDirectPreview.absorbedAmount, sourceCurrency)}
                        </span>{' '}
                        to your share ({formatCurrencyAmount(clearedDirectPreview.nextMyShare, sourceCurrency)} total).
                      </p>
                    )}
                  </div>
                ) : (
                  <div className={`p-2.5 rounded-2xl space-y-2 ${theme.card}`}>
                    <div className="flex items-center justify-between">
                      <span className={`text-[10.5px] font-display font-bold uppercase ${theme.textMuted}`}>
                        Record Payback
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowSettleBox(false)}
                        className={`text-[11px] font-display font-bold ${theme.textMuted}`}
                      >
                        Cancel
                      </button>
                    </div>

                    <div className="w-full max-w-full min-w-0 flex gap-1.5 overflow-x-auto no-scrollbar px-0.5 pb-1.5 pt-0.5">
                      {settleWalletChoices.map((w, index) => (
                        <SelectionChip
                          key={w.id}
                          theme={theme}
                          active={settleWalletId === w.id}
                          accentColor={w.color || ACCOUNT_COLORS[index % ACCOUNT_COLORS.length]}
                          onClick={() => {
                            playQuickChip();
                            setSettleWalletId(w.id);
                          }}
                        >
                          <AppIcon icon={w.icon} fallback="credit-card" className="w-3.5 h-3.5" />
                          <span>{w.name}</span>
                        </SelectionChip>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="number"
                        step={getCurrencyStep(sourceMeta.decimals)}
                        min={getCurrencyStep(sourceMeta.decimals)}
                        max={existingSplitInfo.pendingOwed}
                        aria-label="Payback amount"
                        value={settleAmount}
                        onChange={(e) => setSettleAmount(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleConfirmSettle(false);
                          }
                        }}
                        className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2 text-[16px] leading-snug font-display font-bold tabular-nums focus:outline-none ${theme.input}`}
                      />
                      <input
                        type="date"
                        max={settleDate > todayDateStr ? settleDate : todayDateStr}
                        aria-label="Payback date"
                        value={settleDate}
                        onChange={(e) => setSettleDate(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleConfirmSettle(false);
                          }
                        }}
                        className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2 text-[16px] leading-snug font-sans font-semibold focus:outline-none ${theme.input}`}
                      />
                    </div>

                    {isPartialSettle && clearedAfterSettle ? (
                      <div className="space-y-1.5">
                        <p className={`text-[10.5px] font-medium text-center leading-snug ${theme.textMuted}`}>
                          <span className={`font-display font-bold tabular-nums ${theme.transferText}`}>
                            {formatCurrencyAmount(remainingAfterSettle, sourceCurrency)}
                          </span>{' '}
                          left · Clear makes your share{' '}
                          <span className={`font-display font-bold tabular-nums ${theme.textPrimary}`}>
                            {formatCurrencyAmount(clearedAfterSettle.nextMyShare, sourceCurrency)}
                          </span>
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => handleConfirmSettle(false)}
                            className={`py-2 px-3 rounded-full text-xs font-display font-bold truncate border tactile-press ${theme.pillIdle}`}
                          >
                            Partial +{formatCurrencyAmount(parsedSettleAmt, settleCurrency, { signed: false })}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleConfirmSettle(true)}
                            className={`py-2 px-3 rounded-full text-xs font-display font-bold inline-flex items-center justify-center gap-1 truncate tactile-press ${theme.primaryBtnIncome}`}
                          >
                            <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">+{formatCurrencyAmount(parsedSettleAmt, settleCurrency, { signed: false })} &amp; Clear</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleConfirmSettle(false)}
                        className={`w-full py-2 rounded-full text-xs font-display font-bold tactile-press ${theme.primaryBtnIncome}`}
                      >
                        Confirm +{formatCurrencyAmount(parsedSettleAmt, settleCurrency, { signed: false })}
                      </button>
                    )}
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      <div className="space-y-1">
        <label className={`text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
          Note
        </label>
        <input
          type="text"
          placeholder="Optional note"
          value={noteInput}
          onChange={(e) => setNoteInput(e.target.value)}
          className={`w-full min-w-0 h-11 rounded-2xl px-3.5 py-2.5 text-[16px] leading-snug font-semibold focus:outline-none ${theme.input}`}
        />
      </div>

      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          onClick={() => onDelete(transaction.id)}
          className={`px-4 py-3 rounded-full text-xs font-display font-bold tactile-press ${
            pendingDeleteId === transaction.id ? theme.dangerBtn : theme.dangerSoftBtn
          }`}
        >
          {pendingDeleteId === transaction.id ? 'Confirm Delete' : 'Delete'}
        </button>
        <button
          type="submit"
          className={`flex-1 py-3 rounded-full text-xs font-display font-bold tactile-press ${theme.primaryBtnExpense}`}
        >
          {busy ? 'Saving…' : 'Save Changes'}
        </button>
      </div>
    </BottomSheet>
  );
} 