import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import { SHARED_ICLOUD_SHORTCUT_URL } from '../constants';
import {
  applyChanges,
  insertTransactionSorted,
  newEntryId,
  sortTransactionsDesc,
  walletChanges
} from '../ledger';
import {
  compactOutboxOps,
  createOutboxOp,
  getPendingEntitySets,
  readUserOutbox
} from '../outbox';
import {
  DEFAULT_RATES_USD,
  convertCurrencyAmount,
  formatCurrencyAmount,
  getCurrencyMeta,
  normalizeCurrencyCode,
  roundForCurrency
} from '../currencies';
import {
  allocatePersonSettlement,
  computeClearedMyShare,
  computeSplitShareFromPreset,
  computeSplitSummary,
  findMatchingCategoryObj,
  formatDayGroupLabel,
  formatDisplayAmount,
  formatNoteWithSplitTag,
  formatTransferNote,
  isSettlementTx,
  parseNoteTags,
  roundMoney
} from '../analytics';
import {
  playCopy,
  playDelete,
  playError,
  playKeyDelete,
  playKeyTap,
  playModalOpen,
  playQuickChip,
  playSuccess,
  playUndo
} from '../sounds';
import {
  buildIsoTimestampForDate,
  formatLocalDate,
  getTodayDateString,
  notifySwReloadReady,
  registerSwSafetyCheck
} from './workspaceHelpers';

const UNDO_SYNC_DELAY_MS = 4200;
const MAX_QUICK_ADD_AMOUNT = 99999999.99;

export const DEFAULT_SPLIT_CONFIG = {
  enabled: false,
  mode: 'fraction',
  divisor: 2,
  isCustomN: false,
  customShare: '',
  splitWith: ''
};

export function useTransactionActions({
  userId,
  cachedWorkspace,
  dataVersionRef,
  outboxActiveOpIdRef,
  txHasToAmountColumnRef,
  mutateOutbox,
  enqueueOutboxOp,
  scheduleOutboxDrain,
  flushOutbox,
  broadcastSyncEvent,
  accounts,
  setAccounts,
  categories,
  setCategories,
  transactions,
  setTransactions,
  settings,
  setSettings,
  homeCurrency,
  setWalletCurrencies,
  currencySnapshotRef,
  fxRatesState,
  scheduleCloudCurrencyPush,
  analyticsRange,
  customStartDate,
  customEndDate,
  activityAccountFilter,
  setActivityAccountFilter,
  onOpCommittedExtraRef,
  onWalletsSyncedRef,
  onDateRolloverRef
}) {
  // Keypad State
  const [entryType, setEntryType] = useState('expense');
  const [amountStr, setAmountStr] = useState('0');
  const [transferReceiveAmount, setTransferReceiveAmount] = useState('');
  const [entryDate, setEntryDate] = useState(() => getTodayDateString());
  const [todayDateStr, setTodayDateStr] = useState(() => getTodayDateString());
  const [selectedAccountId, setSelectedAccountId] = useState(
    cachedWorkspace?.wallets?.[0]?.id || ''
  );
  const [destinationAccountId, setDestinationAccountId] = useState(
    cachedWorkspace?.wallets?.[1]?.id || ''
  );
  const [selectedCategoryId, setSelectedCategoryId] = useState(
    cachedWorkspace?.categories?.find((c) => c.type === 'expense')?.id || ''
  );
  const [note, setNote] = useState('');
  const [splitConfig, setSplitConfig] = useState(DEFAULT_SPLIT_CONFIG);
  const [isAmountAnimating, setIsAmountAnimating] = useState(false);

  // Toast, Modal Drafts, Clipboard, Delete & Auth Action State
  const [toast, setToast] = useState(null);
  const [accountDraft, setAccountDraft] = useState(null);
  const [categoryDraft, setCategoryDraft] = useState(null);
  const [editingTransaction, setEditingTransaction] = useState(null);
  const [statementDraft, setStatementDraft] = useState(null);
  const [pendingDeleteId, setPendingDeleteId] = useState(null);
  const [copiedField, setCopiedField] = useState('');
  const [isRotatingToken, setIsRotatingToken] = useState(false);
  const [pendingSignOutConfirm, setPendingSignOutConfirm] = useState(false);

  const amountAnimTimerRef = useRef(null);
  const noteInputRef = useRef(null);
  const toastTimerRef = useRef(null);
  const deleteTimerRef = useRef(null);
  const copiedTimerRef = useRef(null);
  const signOutConfirmTimerRef = useRef(null);
  const isSubmittingTxRef = useRef(false);
  const hasOpenModalRef = useRef(false);

  useEffect(() => {
    hasOpenModalRef.current = Boolean(
      accountDraft || categoryDraft || editingTransaction || statementDraft || isRotatingToken
    );
    if (
      !accountDraft &&
      !categoryDraft &&
      !editingTransaction &&
      !statementDraft &&
      !isRotatingToken
    ) {
      notifySwReloadReady();
    }
  }, [accountDraft, categoryDraft, editingTransaction, statementDraft, isRotatingToken]);

  useEffect(() => {
    return registerSwSafetyCheck(() => {
      if (
        hasOpenModalRef.current ||
        isSubmittingTxRef.current ||
        outboxActiveOpIdRef.current !== null
      ) {
        return false;
      }
      const activeTag = typeof document !== 'undefined' ? document.activeElement?.tagName : '';
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') {
        return false;
      }
      return true;
    });
  }, [outboxActiveOpIdRef]);

  useEffect(() => {
    return () => {
      clearTimeout(toastTimerRef.current);
      clearTimeout(amountAnimTimerRef.current);
      clearTimeout(deleteTimerRef.current);
      clearTimeout(copiedTimerRef.current);
      clearTimeout(signOutConfirmTimerRef.current);
    };
  }, []);

  useEffect(() => {
    onWalletsSyncedRef.current = (wallets) => {
      setSelectedAccountId((prev) =>
        prev && wallets.some((w) => w.id === prev) ? prev : wallets[0]?.id || ''
      );
      setDestinationAccountId((prev) =>
        prev && wallets.some((w) => w.id === prev)
          ? prev
          : wallets[1]?.id || wallets[0]?.id || ''
      );
    };

    onOpCommittedExtraRef.current = (_nextOp, _remainingOps, { pendingTxIds }) => {
      setEditingTransaction((prev) =>
        prev && prev.pendingSync && !pendingTxIds.has(prev.id)
          ? { ...prev, pendingSync: false }
          : prev
      );
    };

    onDateRolloverRef.current = (previousToday, currentToday) => {
      setTodayDateStr(currentToday);
      setEntryDate((prev) => (prev === previousToday ? currentToday : prev));
    };
  }, [onWalletsSyncedRef, onOpCommittedExtraRef, onDateRolloverRef]);

  const showToast = useCallback((message, onUndo = null, durationMs = 2200) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message: String(message), onUndo });
    toastTimerRef.current = setTimeout(() => setToast(null), onUndo ? 4000 : durationMs);
  }, []);

  const confirmOrRunDelete = useCallback(
    (targetId, operation) => {
      if (pendingDeleteId !== targetId) {
        playQuickChip();
        setPendingDeleteId(targetId);
        clearTimeout(deleteTimerRef.current);
        deleteTimerRef.current = setTimeout(() => {
          setPendingDeleteId((prev) => (prev === targetId ? null : prev));
        }, 3000);
        return undefined;
      }
      clearTimeout(deleteTimerRef.current);
      setPendingDeleteId(null);
      return Promise.resolve(operation()).catch((error) => {
        playError();
        showToast(error?.message || 'Unable to delete item. Please retry.');
        return false;
      });
    },
    [pendingDeleteId, showToast]
  );

  // Derived Projections
  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const categoryById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const effectiveDestinationAccountId = useMemo(() => {
    if (
      destinationAccountId &&
      destinationAccountId !== selectedAccountId &&
      accountById.has(destinationAccountId)
    ) {
      return destinationAccountId;
    }
    return accounts.find((a) => a.id !== selectedAccountId)?.id || '';
  }, [destinationAccountId, selectedAccountId, accounts, accountById]);

  const effectiveSelectedCategoryId = useMemo(() => {
    if (entryType === 'transfer') return '';
    if (categories.some((c) => c.id === selectedCategoryId && c.type === entryType)) {
      return selectedCategoryId;
    }
    return categories.find((c) => c.type === entryType)?.id || '';
  }, [categories, entryType, selectedCategoryId]);

  const selectedAccount = useMemo(
    () => accountById.get(selectedAccountId) || accounts[0] || null,
    [accountById, accounts, selectedAccountId]
  );

  const filteredCategories = useMemo(
    () => categories.filter((c) => c?.type === (entryType === 'income' ? 'income' : 'expense')),
    [categories, entryType]
  );

  const resolveTxCategory = useCallback(
    (tx) => {
      const { cleanNote, tagCategoryName, splitWith } = parseNoteTags(tx?.note);
      if (tagCategoryName) {
        const matched = findMatchingCategoryObj(tagCategoryName, categories);
        if (matched) return { category: matched, cleanNote, splitWith };
      }
      return { category: categoryById.get(tx?.category_id) || null, cleanNote, splitWith };
    },
    [categories, categoryById]
  );

  const splitSummary = useMemo(
    () => computeSplitSummary(transactions, accounts, homeCurrency),
    [transactions, accounts, homeCurrency]
  );

  const recurringPresets = useMemo(() => {
    if (entryType === 'transfer') return [];
    const frequencyMap = new Map();
    transactions.slice(0, 120).forEach((tx, index) => {
      if (tx.type !== entryType || isSettlementTx(tx)) return;
      const amount = Number(tx.amount) || 0;
      if (amount <= 0) return;
      const sourceAcct = accountById.get(tx.wallet_id);
      const currency = normalizeCurrencyCode(
        tx.currency || sourceAcct?.currency || homeCurrency,
        homeCurrency
      );
      const { category, cleanNote } = resolveTxCategory(tx);
      const label = cleanNote || category?.name || '';
      if (!label) return;

      const key = `${category?.id || 'none'}|${currency}|${label.toLowerCase()}|${amount}`;
      const recencyWeight = Math.max(0, 1 - index / 120);
      const existing = frequencyMap.get(key);
      if (existing) {
        existing.score += 1.4 + recencyWeight;
      } else {
        frequencyMap.set(key, {
          key,
          label,
          note: cleanNote || '',
          amount,
          currency,
          icon: category?.icon || (entryType === 'income' ? 'arrow-down-left' : 'arrow-up-right'),
          categoryId: category?.id || tx.category_id || '',
          walletId: tx.wallet_id || '',
          score: 1 + recencyWeight
        });
      }
    });
    return Array.from(frequencyMap.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);
  }, [transactions, entryType, accountById, homeCurrency, resolveTxCategory]);

  const homeCurrencyMeta = useMemo(() => getCurrencyMeta(homeCurrency), [homeCurrency]);
  const totalsByCurrency = useMemo(() => {
    const map = new Map();
    const rates = fxRatesState?.rates || DEFAULT_RATES_USD;
    accounts.forEach((account) => {
      const code = normalizeCurrencyCode(account?.currency || homeCurrency, homeCurrency);
      map.set(code, roundForCurrency((map.get(code) || 0) + (Number(account?.balance) || 0), code));
    });
    if (map.size === 0) map.set(homeCurrency, 0);
    return Array.from(map.entries())
      .map(([code, amount]) => ({
        code,
        amount,
        convertedHome: convertCurrencyAmount(amount, code, homeCurrencyMeta.code, rates),
        ...getCurrencyMeta(code)
      }))
      .sort((a, b) =>
        a.code === homeCurrencyMeta.code
          ? -1
          : b.code === homeCurrencyMeta.code
          ? 1
          : Math.abs(b.convertedHome) - Math.abs(a.convertedHome) || a.code.localeCompare(b.code)
      );
  }, [accounts, homeCurrency, homeCurrencyMeta.code, fxRatesState?.rates]);

  const hasMultiCurrencyBalances = totalsByCurrency.length > 1;
  const combinedHomeBalance = useMemo(() => {
    if (!hasMultiCurrencyBalances) return totalsByCurrency[0]?.amount || 0;
    return roundForCurrency(
      totalsByCurrency.reduce((sum, entry) => sum + entry.convertedHome, 0),
      homeCurrencyMeta.code
    );
  }, [hasMultiCurrencyBalances, totalsByCurrency, homeCurrencyMeta.code]);

  const primaryBalanceEntry = totalsByCurrency[0] || {
    code: homeCurrency,
    amount: 0,
    ...homeCurrencyMeta
  };
  const secondaryBalanceEntries = hasMultiCurrencyBalances ? totalsByCurrency : [];

  const currencySymbol = homeCurrencyMeta.symbol;
  const activeKeypadCurrency = normalizeCurrencyCode(
    selectedAccount?.currency || homeCurrency,
    homeCurrency
  );
  const activeKeypadSymbolLen = getCurrencyMeta(activeKeypadCurrency).symbol.length;
  const formattedDisplayAmount = useMemo(
    () => formatDisplayAmount(amountStr, activeKeypadCurrency),
    [amountStr, activeKeypadCurrency]
  );
  const amountFontSizeClass = useMemo(() => {
    const length = formattedDisplayAmount.length + Math.max(0, activeKeypadSymbolLen - 1);
    return length > 14
      ? 'text-[22px]'
      : length > 11
      ? 'text-[26px]'
      : length > 9
      ? 'text-[30px]'
      : length > 7
      ? 'text-[34px]'
      : 'text-[42px]';
  }, [formattedDisplayAmount, activeKeypadSymbolLen]);

  // Keypad Handlers
  const pulseAmountDisplay = useCallback(() => {
    setIsAmountAnimating(true);
    clearTimeout(amountAnimTimerRef.current);
    amountAnimTimerRef.current = setTimeout(() => setIsAmountAnimating(false), 120);
  }, []);

  const handleDigitPress = useCallback(
    (digit) => {
      if (noteInputRef.current && document.activeElement === noteInputRef.current) {
        noteInputRef.current.blur();
      }
      pulseAmountDisplay();

      const activeAccount = accountById.get(selectedAccountId) || accounts[0] || null;
      const activeCurr = normalizeCurrencyCode(activeAccount?.currency || homeCurrency, homeCurrency);
      const maxDecimals = getCurrencyMeta(activeCurr).decimals;

      if (digit === 'CLEAR') {
        playKeyDelete();
        setAmountStr('0');
        return;
      }
      if (digit === 'DEL') {
        playKeyDelete();
        setAmountStr((prev) => (prev.length > 1 ? prev.slice(0, -1) : '0'));
        return;
      }
      if (digit === '.') {
        if (maxDecimals === 0) {
          playError();
          return;
        }
        playKeyTap(digit);
        setAmountStr((prev) => (prev.includes('.') ? prev : `${prev}.`));
        return;
      }

      playKeyTap(digit);
      setAmountStr((prev) => {
        if (prev === '0') return digit;
        if (prev.includes('.') && prev.split('.')[1].length >= maxDecimals) return prev;
        if (prev.replace('.', '').length >= 8) return prev;
        return prev + digit;
      });
    },
    [accountById, accounts, selectedAccountId, homeCurrency, pulseAmountDisplay]
  );

  const handleQuickAddAmount = useCallback(
    (delta) => {
      if (noteInputRef.current && document.activeElement === noteInputRef.current) {
        noteInputRef.current.blur();
      }
      playQuickChip();
      pulseAmountDisplay();
      const activeAccount = accountById.get(selectedAccountId) || accounts[0] || null;
      const activeCurr = normalizeCurrencyCode(activeAccount?.currency || homeCurrency, homeCurrency);
      setAmountStr((prev) =>
        String(
          Math.min(
            MAX_QUICK_ADD_AMOUNT,
            Math.max(0, roundForCurrency((parseFloat(prev) || 0) + delta, activeCurr))
          )
        )
      );
    },
    [accountById, accounts, selectedAccountId, homeCurrency, pulseAmountDisplay]
  );

  const handleSelectKeypadAccount = useCallback(
    (nextId) => {
      setSelectedAccountId(nextId);
      const nextAcct = accountById.get(nextId);
      if (!nextAcct) return;
      const nextCurr = normalizeCurrencyCode(nextAcct.currency || homeCurrency, homeCurrency);
      const nextDecimals = getCurrencyMeta(nextCurr).decimals;
      setAmountStr((prev) => {
        if (!prev || prev === '0' || !prev.includes('.')) return prev;
        const frac = prev.split('.')[1] || '';
        if (frac.length <= nextDecimals) return prev;
        const rounded = roundForCurrency(parseFloat(prev) || 0, nextCurr);
        return String(rounded);
      });
    },
    [accountById, homeCurrency]
  );

  const handleApplyPreset = useCallback(
    (preset) => {
      if (!preset) return;
      playQuickChip();
      pulseAmountDisplay();
      setAmountStr(String(preset.amount));
      setNote(preset.note || '');
      if (preset.categoryId && categories.some((c) => c.id === preset.categoryId)) {
        setSelectedCategoryId(preset.categoryId);
      }
      if (preset.walletId && accounts.some((a) => a.id === preset.walletId)) {
        setSelectedAccountId(preset.walletId);
      }
    },
    [categories, accounts, pulseAmountDisplay]
  );

  const handleSwapTransferAccounts = useCallback(() => {
    if (
      !selectedAccountId ||
      !effectiveDestinationAccountId ||
      selectedAccountId === effectiveDestinationAccountId
    ) {
      return;
    }
    playQuickChip();
    const prevSource = selectedAccountId;
    handleSelectKeypadAccount(effectiveDestinationAccountId);
    setDestinationAccountId(prevSource);
    setTransferReceiveAmount('');
  }, [selectedAccountId, effectiveDestinationAccountId, handleSelectKeypadAccount]);

  const handleEntryTypeChange = useCallback((nextType) => {
    setEntryType(nextType);
    if (nextType !== 'expense') setSplitConfig(DEFAULT_SPLIT_CONFIG);
    if (nextType !== 'transfer') setTransferReceiveAmount('');
  }, []);

  // Transaction CRUD
  const submitTransaction = useCallback(async () => {
    if (isSubmittingTxRef.current) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (!selectedAccountId) {
      playError();
      showToast('Create an account first.');
      setAccountDraft({ mode: 'create' });
      return;
    }
    if (
      entryType === 'transfer' &&
      (!effectiveDestinationAccountId || effectiveDestinationAccountId === selectedAccountId)
    ) {
      playError();
      showToast('Select two distinct accounts.');
      return;
    }

    const sourceAccountObj = accountById.get(selectedAccountId);
    const destAccountObj = accountById.get(effectiveDestinationAccountId);
    const txCurrency = normalizeCurrencyCode(sourceAccountObj?.currency || homeCurrency, homeCurrency);
    const destCurrency = destAccountObj
      ? normalizeCurrencyCode(destAccountObj.currency || homeCurrency, txCurrency)
      : txCurrency;
    const numericAmount = roundForCurrency(parseFloat(amountStr), txCurrency);
    if (!numericAmount || numericAmount <= 0) {
      playError();
      showToast('Enter an amount greater than 0.');
      return;
    }
    const isCrossCurrencyTransfer =
      entryType === 'transfer' && Boolean(destAccountObj) && txCurrency !== destCurrency;

    let receiveAmt = numericAmount;
    if (isCrossCurrencyTransfer) {
      const manualVal = parseFloat(transferReceiveAmount);
      receiveAmt =
        Number.isFinite(manualVal) && manualVal > 0
          ? roundForCurrency(manualVal, destCurrency)
          : convertCurrencyAmount(
              numericAmount,
              txCurrency,
              destCurrency,
              fxRatesState?.rates || DEFAULT_RATES_USD
            );
      if (!receiveAmt || receiveAmt <= 0) {
        playError();
        showToast('Enter a valid receive amount.');
        return;
      }
    }

    let splitCheck = { isSplit: false, myShare: numericAmount, owed: 0, invalid: false };
    if (entryType === 'expense' && splitConfig.enabled) {
      splitCheck = computeSplitShareFromPreset(numericAmount, splitConfig, txCurrency);
      if (splitCheck.invalid) {
        playError();
        showToast(`Enter your share (< ${formatCurrencyAmount(numericAmount, txCurrency)}).`);
        return;
      }
    }

    isSubmittingTxRef.current = true;
    const id = newEntryId();
    const trimmedNote = note.trim();
    const baseNote = isCrossCurrencyTransfer
      ? formatTransferNote(trimmedNote, receiveAmt)
      : trimmedNote;
    const formattedNote = splitCheck.isSplit
      ? formatNoteWithSplitTag(baseNote, splitConfig.splitWith)
      : baseNote;
    const insertPayload = {
      id,
      user_id: userId,
      wallet_id: selectedAccountId,
      to_wallet_id: entryType === 'transfer' ? effectiveDestinationAccountId : null,
      category_id: entryType === 'transfer' ? null : effectiveSelectedCategoryId || null,
      type: entryType,
      amount: numericAmount,
      ...(isCrossCurrencyTransfer && txHasToAmountColumnRef.current ? { to_amount: receiveAmt } : {}),
      ...(splitCheck.isSplit ? { my_share: splitCheck.myShare } : {}),
      note: formattedNote,
      source: 'app',
      created_at: buildIsoTimestampForDate(entryDate)
    };

    try {
      enqueueOutboxOp({
        action: 'insert_tx',
        entityId: id,
        payload: insertPayload
      });
    } catch {
      isSubmittingTxRef.current = false;
      showToast('Device storage is unavailable. Transaction remains on the keypad.');
      return;
    }

    dataVersionRef.current++;
    setTransactions((prev) =>
      insertTransactionSorted(prev, { ...insertPayload, pendingSync: true })
    );
    setAccounts((prev) => applyChanges(prev, new Map(walletChanges(insertPayload))));

    const backdated = entryDate && entryDate !== getTodayDateString();
    setAmountStr('0');
    setTransferReceiveAmount('');
    setNote('');
    setEntryDate(getTodayDateString());
    setSplitConfig(DEFAULT_SPLIT_CONFIG);
    playSuccess(entryType);
    isSubmittingTxRef.current = false;

    if (!navigator.onLine) {
      showToast('Saved offline · Queued for sync');
      return;
    }

    const prefix = entryType === 'income' ? '+' : entryType === 'expense' ? '-' : '⇄ ';
    const dayTag = backdated ? ` (${formatDayGroupLabel(insertPayload.created_at)})` : '';
    const amountBanner = isCrossCurrencyTransfer
      ? `${prefix}${formatCurrencyAmount(numericAmount, txCurrency, { signed: false })} → ${formatCurrencyAmount(receiveAmt, destCurrency, { signed: false })}`
      : `${prefix}${formatCurrencyAmount(numericAmount, txCurrency, { signed: false })}`;
    const splitTag = splitCheck.isSplit
      ? ` · Mine ${formatCurrencyAmount(splitCheck.myShare, txCurrency)}`
      : ' logged';
    showToast(`${amountBanner}${splitTag}${dayTag}`);
  }, [
    userId,
    selectedAccountId,
    entryType,
    effectiveDestinationAccountId,
    accountById,
    homeCurrency,
    amountStr,
    transferReceiveAmount,
    fxRatesState?.rates,
    splitConfig,
    note,
    effectiveSelectedCategoryId,
    entryDate,
    txHasToAmountColumnRef,
    enqueueOutboxOp,
    dataVersionRef,
    setTransactions,
    setAccounts,
    showToast
  ]);

  const deleteTransaction = useCallback(
    async (id) => {
      const target = transactions.find((tx) => tx.id === id);
      if (!target) return;

      const reversalDeltas = new Map(walletChanges(target).map(([k, v]) => [k, -v]));
      const nonZeroReversal = Array.from(reversalDeltas.entries()).filter(
        ([, d]) => roundMoney(d, 3) !== 0
      );
      const linkedSettlementIds = transactions
        .filter((tx) => tx.split_parent_id === id)
        .map((tx) => tx.id);

      const prevOps = readUserOutbox(userId);
      const unSyncedInsertOp = prevOps.find(
        (op) =>
          op.action === 'insert_tx' &&
          op.payload?.id === id &&
          op.opId !== outboxActiveOpIdRef.current &&
          !op.balancesBefore &&
          !(op.appliedWallets && op.appliedWallets.length > 0)
      );

      let queuedDeleteOp = null;
      try {
        queuedDeleteOp = enqueueOutboxOp(
          {
            action: 'delete_tx',
            entityId: id,
            txId: id,
            walletId: target.wallet_id,
            reversalDeltas: nonZeroReversal,
            notBefore: Date.now() + UNDO_SYNC_DELAY_MS
          },
          { wakeDelayMs: UNDO_SYNC_DELAY_MS }
        );
      } catch {
        playError();
        showToast('Device storage is unavailable.');
        return;
      }

      dataVersionRef.current += 1;
      setTransactions((prev) =>
        prev
          .filter((tx) => tx.id !== id)
          .map((tx) => (tx.split_parent_id === id ? { ...tx, split_parent_id: null } : tx))
      );
      setAccounts((prev) => applyChanges(prev, reversalDeltas));
      setEditingTransaction(null);
      playDelete();

      let undone = false;
      showToast('Transaction deleted', () => {
        if (undone) return;
        undone = true;
        setToast(null);

        const linkedSet = new Set(linkedSettlementIds);
        const restoreLocalState = (restoredTx, markPending) => {
          dataVersionRef.current += 1;
          setTransactions((prev) => {
            const relinked = linkedSet.size
              ? prev.map((tx) =>
                  linkedSet.has(tx.id) ? { ...tx, split_parent_id: restoredTx.id } : tx
                )
              : prev;
            return insertTransactionSorted(relinked, { ...restoredTx, pendingSync: markPending });
          });
          setAccounts((prev) => applyChanges(prev, new Map(walletChanges(restoredTx))));
          playUndo();
          showToast(navigator.onLine ? 'Transaction restored' : 'Transaction restored offline');
        };

        const liveOps = readUserOutbox(userId);
        const pendingDeleteOp = liveOps.find(
          (op) => op.opId === queuedDeleteOp.opId && op.opId !== outboxActiveOpIdRef.current
        );
        if (pendingDeleteOp) {
          const restoredCompactedUpdate = pendingDeleteOp.compactedUpdateOp
            ? { ...pendingDeleteOp.compactedUpdateOp, nextAttemptAt: 0, retryCount: 0 }
            : null;
          const nextOps = mutateOutbox((ops) => {
            const withoutDelete = ops.filter((op) => op.opId !== queuedDeleteOp.opId);
            return restoredCompactedUpdate
              ? [...withoutDelete, restoredCompactedUpdate]
              : withoutDelete;
          });
          const { pendingTxIds } = getPendingEntitySets(nextOps);
          restoreLocalState(target, pendingTxIds.has(target.id));
          broadcastSyncEvent('outbox_updated');
          scheduleOutboxDrain(0);
          return;
        }

        if (unSyncedInsertOp) {
          try {
            if (linkedSet.size > 0) {
              mutateOutbox((ops) =>
                ops.map((op) =>
                  op.action === 'insert_tx' &&
                  linkedSet.has(op.payload?.id) &&
                  !op.payload.split_parent_id
                    ? { ...op, payload: { ...op.payload, split_parent_id: unSyncedInsertOp.payload.id } }
                    : op
                )
              );
            }
            enqueueOutboxOp({
              action: 'insert_tx',
              entityId: unSyncedInsertOp.payload.id,
              payload: unSyncedInsertOp.payload,
              ...(linkedSettlementIds.length > 0
                ? { relinkSettlementIds: [...linkedSettlementIds] }
                : {})
            });
            restoreLocalState(target, true);
          } catch {
            showToast('Unable to restore transaction: device storage unavailable.');
          }
          return;
        }

        const { pendingSync: _pending, id: _oldId, ...rawFields } = target;
        if (!txHasToAmountColumnRef.current) delete rawFields.to_amount;
        const restoredPayload = { ...rawFields, id: newEntryId() };
        try {
          if (linkedSet.size > 0) {
            mutateOutbox((ops) =>
              ops.map((op) =>
                op.action === 'insert_tx' &&
                linkedSet.has(op.payload?.id) &&
                !op.balancesBefore &&
                !op.parentCommitted &&
                !(Array.isArray(op.appliedWallets) && op.appliedWallets.length > 0)
                  ? { ...op, payload: { ...op.payload, split_parent_id: restoredPayload.id } }
                  : op
              )
            );
          }
          enqueueOutboxOp({
            action: 'insert_tx',
            entityId: restoredPayload.id,
            payload: restoredPayload,
            ...(linkedSettlementIds.length > 0
              ? { relinkSettlementIds: [...linkedSettlementIds] }
              : {})
          });
          restoreLocalState(restoredPayload, true);
        } catch {
          showToast('Unable to restore transaction: device storage unavailable.');
        }
      });
    },
    [
      transactions,
      userId,
      outboxActiveOpIdRef,
      enqueueOutboxOp,
      showToast,
      dataVersionRef,
      setTransactions,
      setAccounts,
      mutateOutbox,
      broadcastSyncEvent,
      scheduleOutboxDrain,
      txHasToAmountColumnRef
    ]
  );

  const openEditTransactionModal = useCallback((tx) => {
    playModalOpen();
    setPendingDeleteId(null);
    setEditingTransaction(tx);
  }, []);

  // Split Share & Settlement Actions
  const updateSplitShares = useCallback(
    (updates, { delayMs = 0 } = {}) => {
      const validUpdates = updates.filter((u) => u?.tx);
      if (validUpdates.length === 0) return { applied: [], opId: null };

      const shareOp = enqueueOutboxOp(
        {
          action: 'patch_tx_shares',
          entityId: `shares-${validUpdates[0].tx.id}`,
          ...(delayMs > 0 ? { notBefore: Date.now() + delayMs } : {}),
          updates: validUpdates.map((u) => ({
            txId: u.tx.id,
            nextMyShare: u.nextMyShare
          }))
        },
        delayMs > 0 ? { wakeDelayMs: delayMs } : undefined
      );

      const byId = new Map(validUpdates.map((u) => [u.tx.id, u.nextMyShare]));
      dataVersionRef.current += 1;
      setTransactions((prev) =>
        prev.map((tx) =>
          byId.has(tx.id) ? { ...tx, my_share: byId.get(tx.id), pendingSync: true } : tx
        )
      );
      setEditingTransaction((prev) =>
        prev && byId.has(prev.id)
          ? { ...prev, my_share: byId.get(prev.id), pendingSync: true }
          : prev
      );

      return { applied: validUpdates, opId: shareOp.opId };
    },
    [enqueueOutboxOp, dataVersionRef, setTransactions]
  );

  const clearSplitExpenses = useCallback(
    async (targetEntries, { label = '', currencyCode = null } = {}) => {
      const computed = targetEntries
        .map(({ tx, settledAmount = 0, currency = homeCurrency }) => {
          const res = computeClearedMyShare(tx, settledAmount, currency);
          return {
            tx,
            prevMyShare: tx.my_share,
            currency: normalizeCurrencyCode(currency, homeCurrency),
            ...res
          };
        })
        .filter((item) => item.absorbedAmount > 0 || item.nextMyShare !== Number(item.tx.my_share));

      if (computed.length === 0) {
        playError();
        showToast('Nothing pending to clear.');
        return false;
      }

      const { applied, opId: delayedShareOpId } = updateSplitShares(computed, {
        delayMs: UNDO_SYNC_DELAY_MS
      });
      if (applied.length === 0) return false;

      const primaryCurr = currencyCode
        ? normalizeCurrencyCode(currencyCode, homeCurrency)
        : computed[0].currency;
      const sameCurrencyTotal = computed.every((item) => item.currency === primaryCurr);
      const totalAbsorbed = roundForCurrency(
        computed.reduce(
          (sum, item) => sum + (item.currency === primaryCurr ? item.absorbedAmount : 0),
          0
        ),
        primaryCurr
      );

      playSuccess('save');
      const banner =
        computed.length === 1
          ? computed[0].settled > 0
            ? `✓ Cleared · Mine ${formatCurrencyAmount(computed[0].nextMyShare, computed[0].currency)}`
            : `✓ Cleared · Added ${formatCurrencyAmount(computed[0].absorbedAmount, computed[0].currency)} to your spend`
          : sameCurrencyTotal
          ? `✓ Cleared ${label || 'splits'} · Mine +${formatCurrencyAmount(totalAbsorbed, primaryCurr, { signed: false })}`
          : `✓ Cleared ${label || 'splits'}`;

      let undone = false;
      showToast(banner, () => {
        if (undone) return;
        undone = true;
        setToast(null);

        const liveOps = readUserOutbox(userId);
        const pendingPatch = delayedShareOpId
          ? liveOps.find(
              (op) => op.opId === delayedShareOpId && op.opId !== outboxActiveOpIdRef.current
            )
          : null;
        const cancelledIds = new Set();
        if (pendingPatch) {
          (pendingPatch.updates || []).forEach((u) => cancelledIds.add(u.txId));
          mutateOutbox((ops) => ops.filter((op) => op.opId !== delayedShareOpId));
          broadcastSyncEvent('outbox_updated');
        }

        const fallbackRestore = applied.filter((item) => !cancelledIds.has(item.tx.id));
        if (cancelledIds.size > 0) {
          const nextOps = readUserOutbox(userId);
          const { pendingTxIds } = getPendingEntitySets(nextOps);
          const prevById = new Map(
            applied.filter((i) => cancelledIds.has(i.tx.id)).map((i) => [i.tx.id, i.prevMyShare])
          );
          dataVersionRef.current += 1;
          setTransactions((prev) =>
            prev.map((tx) =>
              prevById.has(tx.id)
                ? { ...tx, my_share: prevById.get(tx.id), pendingSync: pendingTxIds.has(tx.id) }
                : tx
            )
          );
          setEditingTransaction((prev) =>
            prev && prevById.has(prev.id)
              ? { ...prev, my_share: prevById.get(prev.id), pendingSync: pendingTxIds.has(prev.id) }
              : prev
          );
          scheduleOutboxDrain(0);
        }
        if (fallbackRestore.length > 0) {
          updateSplitShares(
            fallbackRestore.map((item) => ({
              tx: { ...item.tx, my_share: item.nextMyShare },
              nextMyShare: item.prevMyShare
            }))
          );
        }
        playUndo();
        showToast('Split clear undone');
      });

      return true;
    },
    [
      homeCurrency,
      userId,
      outboxActiveOpIdRef,
      updateSplitShares,
      showToast,
      mutateOutbox,
      broadcastSyncEvent,
      dataVersionRef,
      setTransactions,
      scheduleOutboxDrain
    ]
  );

  const clearSingleSplit = useCallback(
    async (parentTx) => {
      const splitInfo = splitSummary.splitInfoById.get(parentTx.id);
      if (!splitInfo || splitInfo.pendingOwed <= 0) {
        playError();
        showToast('Split is already settled.');
        return false;
      }
      return clearSplitExpenses([
        { tx: parentTx, settledAmount: splitInfo.settledAmount, currency: splitInfo.currency }
      ]);
    },
    [splitSummary, showToast, clearSplitExpenses]
  );

  const clearPersonSplits = useCallback(
    async (personBalance, targetCurrency = null) => {
      const currencies = targetCurrency
        ? [normalizeCurrencyCode(targetCurrency, homeCurrency)]
        : (personBalance?.pendingByCurrency || []).map((c) => c.currency);
      const scopedIds = new Set();
      currencies.forEach((code) => {
        (personBalance?.pendingTxIdsByCurrency?.[code] || []).forEach((id) => scopedIds.add(id));
      });
      if (scopedIds.size === 0) {
        (personBalance?.pendingTxIds || []).forEach((id) => scopedIds.add(id));
      }

      const entries = transactions
        .filter((tx) => scopedIds.has(tx.id))
        .map((tx) => {
          const info = splitSummary.splitInfoById.get(tx.id);
          if (!info || info.pendingOwed <= 0) return null;
          return { tx, settledAmount: info.settledAmount, currency: info.currency };
        })
        .filter(Boolean);

      if (entries.length === 0) {
        playError();
        showToast('Nothing pending to clear.');
        return false;
      }

      return clearSplitExpenses(entries, {
        label: personBalance?.name || '',
        currencyCode: currencies[0] || personBalance?.currency || homeCurrency
      });
    },
    [homeCurrency, transactions, splitSummary, showToast, clearSplitExpenses]
  );

  const recordSettlement = useCallback(
    async (parentTx, draft) => {
      const splitInfo = splitSummary.splitInfoById.get(parentTx.id);
      const pendingOwed = splitInfo?.pendingOwed || 0;
      const splitCurrency =
        splitInfo?.currency ||
        normalizeCurrencyCode(
          accountById.get(parentTx.wallet_id)?.currency || homeCurrency,
          homeCurrency
        );
      const targetCurrency = normalizeCurrencyCode(
        accountById.get(draft.walletId)?.currency || splitCurrency,
        splitCurrency
      );
      const settleAmount = roundForCurrency(parseFloat(draft.amount), splitCurrency);
      const clearRemaining = Boolean(draft.clearRemaining);

      if (!settleAmount || settleAmount <= 0) {
        playError();
        showToast('Enter a payback amount greater than 0.');
        return false;
      }
      if (settleAmount > pendingOwed) {
        playError();
        showToast(
          `Payback cannot exceed ${formatCurrencyAmount(pendingOwed, splitCurrency)} pending.`
        );
        return false;
      }
      if (!draft.walletId) {
        playError();
        showToast('Select an account for payback.');
        return false;
      }
      if (targetCurrency !== splitCurrency) {
        playError();
        showToast(`Select a ${splitCurrency} account for payback.`);
        return false;
      }

      const clearedPreview = clearRemaining
        ? computeClearedMyShare(
            parentTx,
            (splitInfo?.settledAmount || 0) + settleAmount,
            splitCurrency
          )
        : null;
      const shouldUpdateShare = Boolean(
        clearRemaining && clearedPreview && clearedPreview.absorbedAmount > 0
      );

      const id = newEntryId();
      const { cleanNote: parentNote, splitWith: parentSplitWith } = parseNoteTags(parentTx.note);
      const paybackTitle = [parentSplitWith, parentNote].filter(Boolean).join(' · ');
      const insertPayload = {
        id,
        user_id: userId,
        wallet_id: draft.walletId,
        to_wallet_id: null,
        category_id: null,
        type: 'income',
        amount: settleAmount,
        note: paybackTitle ? `Payback · ${paybackTitle}` : 'Split Payback',
        source: 'app',
        split_parent_id: parentTx.id,
        created_at: buildIsoTimestampForDate(draft.date)
      };

      let nextOps;
      try {
        nextOps = mutateOutbox((ops) => {
          let next = ops;
          if (shouldUpdateShare) {
            next = compactOutboxOps(
              next,
              createOutboxOp({
                userId,
                action: 'patch_tx_shares',
                entityId: parentTx.id,
                updates: [{ txId: parentTx.id, nextMyShare: clearedPreview.nextMyShare }]
              }),
              { activeOpId: outboxActiveOpIdRef.current }
            );
          }
          next = compactOutboxOps(
            next,
            createOutboxOp({
              userId,
              action: 'insert_tx',
              entityId: id,
              payload: insertPayload
            }),
            { activeOpId: outboxActiveOpIdRef.current }
          );
          return next;
        });
      } catch {
        showToast('Device storage is unavailable.');
        return false;
      }

      const { pendingTxIds } = getPendingEntitySets(nextOps);
      dataVersionRef.current++;
      setTransactions((prev) => {
        const updated = shouldUpdateShare
          ? prev.map((tx) =>
              tx.id === parentTx.id
                ? { ...tx, my_share: clearedPreview.nextMyShare, pendingSync: pendingTxIds.has(tx.id) }
                : tx
            )
          : prev;
        return insertTransactionSorted(updated, { ...insertPayload, pendingSync: true });
      });
      if (shouldUpdateShare) {
        setEditingTransaction((prev) =>
          prev && prev.id === parentTx.id
            ? { ...prev, my_share: clearedPreview.nextMyShare, pendingSync: pendingTxIds.has(prev.id) }
            : prev
        );
      }
      setAccounts((prev) => applyChanges(prev, new Map(walletChanges(insertPayload))));
      broadcastSyncEvent('outbox_updated');
      scheduleOutboxDrain(0);
      playSuccess('income');
      showToast(
        shouldUpdateShare
          ? `✓ +${formatCurrencyAmount(settleAmount, targetCurrency, { signed: false })} · Cleared (Mine ${formatCurrencyAmount(clearedPreview.nextMyShare, splitCurrency)})`
          : navigator.onLine
          ? `+${formatCurrencyAmount(settleAmount, targetCurrency, { signed: false })} settled`
          : `+${formatCurrencyAmount(settleAmount, targetCurrency, { signed: false })} settled offline`
      );
      return true;
    },
    [
      splitSummary,
      accountById,
      homeCurrency,
      userId,
      outboxActiveOpIdRef,
      mutateOutbox,
      dataVersionRef,
      setTransactions,
      setAccounts,
      broadcastSyncEvent,
      scheduleOutboxDrain,
      showToast
    ]
  );

  const settlePersonSplits = useCallback(
    async (personBalance, targetWalletId, options = {}) => {
      const { amount: rawAmount = null, date = null, clearRemaining = false } = options || {};
      const walletId = targetWalletId || accounts[0]?.id;
      if (!walletId) {
        playError();
        showToast('Select an account for payback.');
        return false;
      }
      const targetWalletCurr = normalizeCurrencyCode(
        accountById.get(walletId)?.currency || personBalance?.currency || homeCurrency,
        homeCurrency
      );
      const scopedPendingIds = personBalance?.pendingTxIdsByCurrency?.[targetWalletCurr] || [];
      const pendingIdSet = new Set(scopedPendingIds);
      if (pendingIdSet.size === 0) {
        playError();
        showToast('Nothing pending to settle.');
        return false;
      }

      const pendingParents = transactions.filter((tx) => pendingIdSet.has(tx.id));
      const pendingWithInfo = pendingParents
        .map((tx) => {
          const info = splitSummary.splitInfoById.get(tx.id);
          if (!info || info.pendingOwed <= 0) return null;
          return { tx, pendingOwed: info.pendingOwed, settledAmount: info.settledAmount };
        })
        .filter(Boolean);

      const totalPendingInCurr = roundForCurrency(
        pendingWithInfo.reduce((sum, item) => sum + item.pendingOwed, 0),
        targetWalletCurr
      );
      if (totalPendingInCurr <= 0) {
        playError();
        showToast('Nothing pending to settle.');
        return false;
      }

      const parsedRequested =
        rawAmount !== null && rawAmount !== undefined && String(rawAmount).trim() !== ''
          ? roundForCurrency(parseFloat(rawAmount), targetWalletCurr)
          : totalPendingInCurr;

      if (clearRemaining && parsedRequested === 0) {
        return clearPersonSplits(personBalance, targetWalletCurr);
      }

      if (!parsedRequested || parsedRequested <= 0) {
        playError();
        showToast('Enter a payback amount greater than 0.');
        return false;
      }
      if (parsedRequested > totalPendingInCurr) {
        playError();
        showToast(
          `Payback cannot exceed ${formatCurrencyAmount(totalPendingInCurr, targetWalletCurr)} pending.`
        );
        return false;
      }

      const allocationPlan = allocatePersonSettlement(
        pendingWithInfo,
        parsedRequested,
        targetWalletCurr
      );
      const shareUpdates = clearRemaining
        ? allocationPlan.allocations
            .filter((item) => item.absorbedIfCleared > 0)
            .map((item) => ({
              tx: item.tx,
              nextMyShare: item.nextMyShareIfCleared,
              absorbed: item.absorbedIfCleared
            }))
        : [];

      const createdAtBase = buildIsoTimestampForDate(date || getTodayDateString());
      const entries = allocationPlan.allocations
        .filter((item) => item.paybackAmount > 0)
        .map((item, idx) => {
          const id = newEntryId();
          const { cleanNote: pNote } = parseNoteTags(item.tx.note);
          const timestampMs = Date.parse(createdAtBase) + idx;
          return {
            id,
            user_id: userId,
            wallet_id: walletId,
            to_wallet_id: null,
            category_id: null,
            type: 'income',
            amount: item.paybackAmount,
            note: pNote
              ? `Payback · ${personBalance.name} · ${pNote}`
              : `Payback · ${personBalance.name}`,
            source: 'app',
            split_parent_id: item.tx.id,
            created_at: Number.isFinite(timestampMs)
              ? new Date(timestampMs).toISOString()
              : createdAtBase
          };
        });

      if (entries.length === 0 && shareUpdates.length === 0) return false;

      let nextOps;
      try {
        nextOps = mutateOutbox((ops) => {
          let next = ops;
          if (shareUpdates.length > 0) {
            next = compactOutboxOps(
              next,
              createOutboxOp({
                userId,
                action: 'patch_tx_shares',
                entityId: `settle-shares-${Date.now()}`,
                updates: shareUpdates.map((u) => ({
                  txId: u.tx.id,
                  nextMyShare: u.nextMyShare
                }))
              }),
              { activeOpId: outboxActiveOpIdRef.current }
            );
          }
          for (const payload of entries) {
            next = compactOutboxOps(
              next,
              createOutboxOp({
                userId,
                action: 'insert_tx',
                entityId: payload.id,
                payload
              }),
              { activeOpId: outboxActiveOpIdRef.current }
            );
          }
          return next;
        });
      } catch {
        showToast('Device storage is unavailable.');
        return false;
      }

      const totalSettled = roundForCurrency(
        entries.reduce((sum, entry) => sum + entry.amount, 0),
        targetWalletCurr
      );
      const totalAbsorbed = roundForCurrency(
        shareUpdates.reduce((sum, item) => sum + item.absorbed, 0),
        targetWalletCurr
      );
      const { pendingTxIds } = getPendingEntitySets(nextOps);
      const shareById = new Map(shareUpdates.map((u) => [u.tx.id, u.nextMyShare]));

      dataVersionRef.current++;
      setTransactions((prev) => {
        let next =
          shareById.size > 0
            ? prev.map((tx) =>
                shareById.has(tx.id)
                  ? {
                      ...tx,
                      my_share: shareById.get(tx.id),
                      pendingSync: pendingTxIds.has(tx.id)
                    }
                  : tx
              )
            : prev;
        for (const entry of entries) {
          next = insertTransactionSorted(next, { ...entry, pendingSync: true });
        }
        return next;
      });
      if (totalSettled > 0) {
        setAccounts((prev) => applyChanges(prev, new Map([[walletId, totalSettled]])));
      }
      broadcastSyncEvent('outbox_updated');
      scheduleOutboxDrain(0);
      playSuccess('income');
      showToast(
        shareUpdates.length > 0
          ? `✓ +${formatCurrencyAmount(totalSettled, targetWalletCurr, { signed: false })} · Cleared ${personBalance.name} (Mine +${formatCurrencyAmount(totalAbsorbed, targetWalletCurr, { signed: false })})`
          : navigator.onLine
          ? `+${formatCurrencyAmount(totalSettled, targetWalletCurr, { signed: false })} settled from ${personBalance.name}`
          : `+${formatCurrencyAmount(totalSettled, targetWalletCurr, { signed: false })} settled offline`
      );
      return true;
    },
    [
      accounts,
      accountById,
      homeCurrency,
      transactions,
      splitSummary,
      userId,
      outboxActiveOpIdRef,
      mutateOutbox,
      dataVersionRef,
      setTransactions,
      setAccounts,
      broadcastSyncEvent,
      scheduleOutboxDrain,
      clearPersonSplits,
      showToast
    ]
  );

  const saveEditedTransaction = useCallback(
    async (originalTx, draft) => {
      const nextAccountId = draft.walletId || originalTx.wallet_id;
      const nextDestId = originalTx.type === 'transfer' ? draft.toWalletId : null;
      if (originalTx.type === 'transfer' && (!nextDestId || nextAccountId === nextDestId)) {
        playError();
        showToast('Select two distinct accounts.');
        return;
      }

      const srcWallet = accountById.get(nextAccountId);
      const destWallet = nextDestId ? accountById.get(nextDestId) : null;
      const srcCurr = normalizeCurrencyCode(srcWallet?.currency || homeCurrency, homeCurrency);
      const destCurr = destWallet
        ? normalizeCurrencyCode(destWallet.currency || homeCurrency, srcCurr)
        : srcCurr;
      const newAmount = roundForCurrency(parseFloat(draft.amount), srcCurr);
      if (!newAmount || newAmount <= 0) {
        playError();
        showToast('Enter a valid amount greater than 0.');
        return;
      }
      const isCrossTransfer =
        originalTx.type === 'transfer' && Boolean(destWallet) && srcCurr !== destCurr;

      let nextReceiveAmt = null;
      if (isCrossTransfer) {
        const rawRecv = parseFloat(draft.receiveAmount);
        nextReceiveAmt =
          Number.isFinite(rawRecv) && rawRecv > 0
            ? roundForCurrency(rawRecv, destCurr)
            : convertCurrencyAmount(
                newAmount,
                srcCurr,
                destCurr,
                fxRatesState?.rates || DEFAULT_RATES_USD
              );
      }

      if (isSettlementTx(originalTx)) {
        const parentTx = transactions.find((tx) => tx.id === originalTx.split_parent_id);
        if (parentTx) {
          const parentInfo = splitSummary.splitInfoById.get(parentTx.id);
          const parentCurr =
            parentInfo?.currency ||
            normalizeCurrencyCode(accountById.get(parentTx.wallet_id)?.currency || homeCurrency, homeCurrency);
          if (srcCurr !== parentCurr) {
            playError();
            showToast(`Payback account must use ${parentCurr}.`);
            return;
          }
          const maxAllowed = roundForCurrency(
            (parentInfo?.pendingOwed || 0) + (Number(originalTx.amount) || 0),
            parentCurr
          );
          if (newAmount > maxAllowed) {
            playError();
            showToast(`Payback cannot exceed ${formatCurrencyAmount(maxAllowed, parentCurr)} remaining.`);
            return;
          }
        }
      }

      const splitInfo = splitSummary.splitInfoById.get(originalTx.id);
      const settledAmount = splitInfo?.settledAmount || 0;
      const nextMyShare =
        originalTx.type === 'expense' && draft.myShare !== null && draft.myShare !== undefined
          ? roundForCurrency(draft.myShare, srcCurr)
          : null;

      if (originalTx.type === 'expense') {
        const origSplitCurr =
          splitInfo?.currency ||
          normalizeCurrencyCode(accountById.get(originalTx.wallet_id)?.currency || homeCurrency, homeCurrency);
        if (settledAmount > 0 && srcCurr !== origSplitCurr) {
          playError();
          showToast(`Account currency must match ${origSplitCurr} for settled splits.`);
          return;
        }
        if (draft.myShare !== null && draft.myShare !== undefined) {
          if (!Number.isFinite(draft.myShare) || nextMyShare < 0 || nextMyShare >= newAmount) {
            playError();
            showToast(`Enter your share (< ${formatCurrencyAmount(newAmount, srcCurr)}).`);
            return;
          }
          if (roundForCurrency(newAmount - nextMyShare, srcCurr) < settledAmount) {
            playError();
            showToast(
              `Owed amount cannot be less than ${formatCurrencyAmount(settledAmount, srcCurr)} settled.`
            );
            return;
          }
        } else if (settledAmount > 0) {
          playError();
          showToast('Delete linked paybacks before removing split.');
          return;
        }
      }

      const origDate = originalTx.created_at ? new Date(originalTx.created_at) : new Date();
      const origDateStr = !isNaN(origDate.getTime()) ? formatLocalDate(origDate) : '';
      const nextCreatedAt =
        draft.date && draft.date !== origDateStr
          ? buildIsoTimestampForDate(draft.date, originalTx.created_at)
          : originalTx.created_at;

      const shouldIncludeMyShare =
        originalTx.type === 'expense' &&
        (nextMyShare !== null || (originalTx.my_share !== undefined && originalTx.my_share !== null));
      const nextSplitWith =
        originalTx.type === 'expense' && nextMyShare !== null ? draft.splitWith || '' : '';

      const nextNote =
        originalTx.type === 'transfer'
          ? formatTransferNote(draft.note, isCrossTransfer ? nextReceiveAmt : null)
          : formatNoteWithSplitTag(draft.note, nextSplitWith);

      const shouldSyncToAmount = Boolean(
        txHasToAmountColumnRef.current || isCrossTransfer || originalTx.to_amount !== undefined
      );

      const updatedFields = {
        amount: newAmount,
        note: nextNote,
        wallet_id: nextAccountId,
        to_wallet_id: nextDestId,
        ...(shouldSyncToAmount ? { to_amount: isCrossTransfer ? nextReceiveAmt : null } : {}),
        category_id:
          originalTx.type === 'transfer' || isSettlementTx(originalTx)
            ? null
            : draft.categoryId || null,
        ...(shouldIncludeMyShare ? { my_share: nextMyShare } : {}),
        created_at: nextCreatedAt
      };

      const nextTx = {
        ...originalTx,
        ...updatedFields,
        to_amount: isCrossTransfer ? nextReceiveAmt : null,
        pendingSync: true
      };
      const balanceDeltas = new Map(walletChanges(originalTx).map(([id, amount]) => [id, -amount]));
      for (const [id, amount] of walletChanges(nextTx)) {
        balanceDeltas.set(id, roundMoney((balanceDeltas.get(id) || 0) + amount, 3));
      }
      const nonZeroDeltas = Array.from(balanceDeltas.entries()).filter(
        ([, d]) => roundMoney(d, 3) !== 0
      );

      try {
        enqueueOutboxOp({
          action: 'update_tx',
          entityId: originalTx.id,
          txId: originalTx.id,
          walletId: originalTx.wallet_id,
          fields: updatedFields,
          balanceDeltas: nonZeroDeltas
        });
      } catch {
        playError();
        showToast('Device storage is unavailable.');
        return;
      }

      setAccounts((prev) => applyChanges(prev, balanceDeltas));
      setTransactions((prev) =>
        sortTransactionsDesc(prev.map((tx) => (tx.id === originalTx.id ? nextTx : tx)))
      );
      setEditingTransaction(null);
      playSuccess('save');
      showToast(navigator.onLine ? 'Transaction updated' : 'Updated locally · Queued for sync');
    },
    [
      accountById,
      homeCurrency,
      fxRatesState?.rates,
      transactions,
      splitSummary,
      txHasToAmountColumnRef,
      enqueueOutboxOp,
      setAccounts,
      setTransactions,
      showToast
    ]
  );

  // Account & Category CRUD
  const saveAccount = useCallback(
    async (fields, accountId) => {
      const { currency: rawCurrency, ...baseFields } = fields || {};
      const nextCurrency = normalizeCurrencyCode(rawCurrency || homeCurrency, homeCurrency);
      const dbFields = { ...baseFields, currency: nextCurrency };
      const isNew = !accountId;
      const targetId = accountId || newEntryId();
      const existingAccount = accountId ? accounts.find((a) => a.id === accountId) : null;
      const nowIso = new Date().toISOString();

      const nextWallet = isNew
        ? {
            id: targetId,
            user_id: userId,
            balance: 0,
            ...baseFields,
            currency: nextCurrency,
            created_at: nowIso,
            pendingSync: true
          }
        : {
            ...existingAccount,
            ...baseFields,
            balance: baseFields.balance !== undefined ? baseFields.balance : existingAccount?.balance ?? 0,
            currency: nextCurrency,
            pendingSync: true
          };

      try {
        enqueueOutboxOp({
          action: 'upsert_wallet',
          entityId: targetId,
          walletId: targetId,
          isNew,
          fields: isNew ? { ...dbFields, user_id: userId } : dbFields
        });
      } catch {
        playError();
        showToast('Device storage is unavailable.');
        return false;
      }

      const nextCurrenciesMap = {
        ...(currencySnapshotRef.current.walletCurrencies || {}),
        [targetId]: nextCurrency
      };
      setWalletCurrencies(nextCurrenciesMap);
      scheduleCloudCurrencyPush({ walletCurrencies: nextCurrenciesMap });

      setAccounts((prev) =>
        isNew
          ? [...prev, nextWallet]
          : prev.map((item) => (item.id === targetId ? nextWallet : item))
      );
      setSelectedAccountId((prev) => prev || targetId);
      setAccountDraft(null);
      playSuccess('save');
      showToast(isNew ? 'Account created' : 'Account updated');
      return true;
    },
    [
      homeCurrency,
      accounts,
      userId,
      enqueueOutboxOp,
      currencySnapshotRef,
      setWalletCurrencies,
      scheduleCloudCurrencyPush,
      setAccounts,
      showToast
    ]
  );

  const deleteAccount = useCallback(
    async (id) => {
      try {
        enqueueOutboxOp({
          action: 'delete_wallet',
          entityId: id,
          walletId: id
        });
      } catch {
        playError();
        showToast('Device storage is unavailable.');
        return false;
      }
      playDelete();

      const remaining = accounts.filter((a) => a.id !== id);
      setAccounts(remaining);
      if (currencySnapshotRef.current.walletCurrencies?.[id]) {
        const nextMap = { ...currencySnapshotRef.current.walletCurrencies };
        delete nextMap[id];
        setWalletCurrencies(nextMap);
        scheduleCloudCurrencyPush({ walletCurrencies: nextMap });
      }
      setTransactions((prev) =>
        prev
          .filter((tx) => tx.wallet_id !== id)
          .map((tx) => (tx.to_wallet_id === id ? { ...tx, to_wallet_id: null } : tx))
      );

      const nextSelected = selectedAccountId === id ? remaining[0]?.id || '' : selectedAccountId;
      if (selectedAccountId === id) setSelectedAccountId(nextSelected);
      if (destinationAccountId === id) {
        setDestinationAccountId((remaining.find((a) => a.id !== nextSelected) || remaining[0])?.id || '');
      }
      if (activityAccountFilter === id) setActivityAccountFilter('all');
      if (accountDraft?.account?.id === id) setAccountDraft(null);
      showToast('Account deleted');
      return true;
    },
    [
      accounts,
      enqueueOutboxOp,
      setAccounts,
      currencySnapshotRef,
      setWalletCurrencies,
      scheduleCloudCurrencyPush,
      setTransactions,
      selectedAccountId,
      destinationAccountId,
      activityAccountFilter,
      setActivityAccountFilter,
      accountDraft,
      showToast
    ]
  );

  const saveCategory = useCallback(
    async (fields, categoryId) => {
      const isNew = !categoryId;
      const targetId = categoryId || newEntryId();
      const existingCategory = categoryId ? categories.find((c) => c.id === categoryId) : null;
      const nowIso = new Date().toISOString();

      const nextCategory = isNew
        ? {
            id: targetId,
            user_id: userId,
            ...fields,
            created_at: nowIso,
            pendingSync: true
          }
        : {
            ...existingCategory,
            ...fields,
            pendingSync: true
          };

      try {
        enqueueOutboxOp({
          action: 'upsert_category',
          entityId: targetId,
          categoryId: targetId,
          isNew,
          fields: isNew ? { ...fields, user_id: userId } : fields
        });
      } catch {
        playError();
        showToast('Device storage is unavailable.');
        return false;
      }

      setCategories((prev) =>
        isNew
          ? [...prev, nextCategory]
          : prev.map((item) => (item.id === targetId ? nextCategory : item))
      );
      setCategoryDraft(null);
      playSuccess('save');
      showToast(isNew ? 'Category created' : 'Category updated');
      return true;
    },
    [categories, userId, enqueueOutboxOp, setCategories, showToast]
  );

  const deleteCategory = useCallback(
    async (id) => {
      try {
        enqueueOutboxOp({
          action: 'delete_category',
          entityId: id,
          categoryId: id
        });
      } catch {
        playError();
        showToast('Device storage is unavailable.');
        return false;
      }
      playDelete();

      setCategories((prev) => prev.filter((c) => c.id !== id));
      setTransactions((prev) =>
        prev.map((tx) => (tx.category_id === id ? { ...tx, category_id: null } : tx))
      );
      if (categoryDraft?.category?.id === id) setCategoryDraft(null);
      showToast('Category deleted');
      return true;
    },
    [enqueueOutboxOp, setCategories, setTransactions, categoryDraft, showToast]
  );

  // Settings / Utility Actions
  const regenerateShortcutToken = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      playError();
      showToast('Connect to the internet to rotate your Shortcut token.');
      return;
    }
    setIsRotatingToken(true);
    try {
      const token = Array.from(crypto.getRandomValues(new Uint8Array(16)))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
      const { error } = await supabase
        .from('user_settings')
        .update({ shortcut_token: token })
        .eq('user_id', userId)
        .select('user_id')
        .single();
      if (error) throw error;
      setSettings((prev) => ({ ...prev, shortcut_token: token }));
      playSuccess('save');
      showToast('Security token rotated');
    } catch (err) {
      playError();
      showToast(err?.message || 'Unable to rotate token. Please retry.');
    } finally {
      setIsRotatingToken(false);
    }
  }, [userId, setSettings, showToast]);

  const copyToClipboard = useCallback(
    async (text, fieldKey) => {
      try {
        await navigator.clipboard.writeText(text || '');
        playCopy();
        setCopiedField(fieldKey);
        showToast('Copied to clipboard');
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => setCopiedField(''), 2000);
      } catch {
        playError();
        showToast('Clipboard access blocked. Copy manually.');
      }
    },
    [showToast]
  );

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const shortcutEndpointUrl = origin ? `${origin}/api/shortcut` : '/api/shortcut';
  const personalShortcutUrl =
    settings?.shortcut_token && origin
      ? `${origin}/api/shortcut?token=${encodeURIComponent(settings.shortcut_token)}`
      : '';

  const installAppleShortcut = useCallback(
    ({ navigate = true } = {}) => {
      const targetCopyUrl = personalShortcutUrl || shortcutEndpointUrl;
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(targetCopyUrl)
          .then(() => {
            playCopy();
            showToast(
              personalShortcutUrl
                ? 'Personal URL copied · Opening Shortcuts'
                : 'Endpoint copied · Opening Shortcuts'
            );
          })
          .catch(() => {
            showToast('Opening Shortcuts · Copy URL above if needed');
          });
      } else {
        showToast('Opening Shortcuts · Copy URL above if needed');
      }
      if (navigate && typeof window !== 'undefined') {
        setTimeout(() => {
          window.location.href = SHARED_ICLOUD_SHORTCUT_URL;
        }, 150);
      }
    },
    [personalShortcutUrl, shortcutEndpointUrl, showToast]
  );

  const handleSignOut = useCallback(async () => {
    const currentOutbox = readUserOutbox(userId);
    if (currentOutbox.length > 0) {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        showToast(
          `Syncing ${currentOutbox.length} pending change${currentOutbox.length === 1 ? '' : 's'}…`
        );
        try {
          await flushOutbox({ ignoreBackoff: true, bypassUndoBuffer: true });
        } catch {}
      }
      const remaining = readUserOutbox(userId);
      if (remaining.length > 0 && !pendingSignOutConfirm) {
        playQuickChip();
        setPendingSignOutConfirm(true);
        clearTimeout(signOutConfirmTimerRef.current);
        signOutConfirmTimerRef.current = setTimeout(() => setPendingSignOutConfirm(false), 5000);
        showToast(
          `${remaining.length} change${remaining.length === 1 ? '' : 's'} not synced yet. Tap Sign Out again to leave anyway.`,
          null,
          4500
        );
        return;
      }
    }
    clearTimeout(signOutConfirmTimerRef.current);
    setPendingSignOutConfirm(false);
    playDelete();
    const { error } = await supabase.auth.signOut();
    if (error) showToast('Sign-out failed. Please retry when online.');
  }, [userId, flushOutbox, pendingSignOutConfirm, showToast]);

  const openStatementModal = useCallback(
    (opts = {}) => {
      if (accounts.length === 0) {
        playError();
        showToast('Add an account before generating a statement.');
        return;
      }
      playModalOpen();
      setStatementDraft({
        initialRange: opts.initialRange || analyticsRange || 'month',
        initialCustomStart: opts.initialCustomStart ?? customStartDate ?? '',
        initialCustomEnd: opts.initialCustomEnd ?? customEndDate ?? '',
        initialAccountIds:
          Array.isArray(opts.initialAccountIds) && opts.initialAccountIds.length > 0
            ? opts.initialAccountIds
            : null
      });
    },
    [accounts.length, analyticsRange, customStartDate, customEndDate, showToast]
  );

  const openNewAccountModal = useCallback(() => {
    playModalOpen();
    setPendingDeleteId(null);
    setAccountDraft({ mode: 'create' });
  }, []);

  const openEditAccountModal = useCallback((account) => {
    playModalOpen();
    setPendingDeleteId(null);
    setAccountDraft({ mode: 'edit', account });
  }, []);

  const openNewCategoryModal = useCallback((defaultType = 'expense') => {
    playModalOpen();
    setPendingDeleteId(null);
    setCategoryDraft({ mode: 'create', defaultType });
  }, []);

  const openEditCategoryModal = useCallback((category) => {
    playModalOpen();
    setPendingDeleteId(null);
    setCategoryDraft({ mode: 'edit', category });
  }, []);

  return {
    // Keypad State & Setters
    entryType,
    amountStr,
    transferReceiveAmount,
    setTransferReceiveAmount,
    entryDate,
    setEntryDate,
    todayDateStr,
    selectedAccountId,
    destinationAccountId: effectiveDestinationAccountId,
    setDestinationAccountId,
    selectedCategoryId: effectiveSelectedCategoryId,
    setSelectedCategoryId,
    note,
    setNote,
    splitConfig,
    setSplitConfig,
    isAmountAnimating,
    noteInputRef,
    // Modals, Toast & UI Feedback State
    toast,
    showToast,
    accountDraft,
    setAccountDraft,
    categoryDraft,
    setCategoryDraft,
    editingTransaction,
    setEditingTransaction,
    statementDraft,
    setStatementDraft,
    pendingDeleteId,
    setPendingDeleteId,
    confirmOrRunDelete,
    copiedField,
    isRotatingToken,
    pendingSignOutConfirm,
    // Derived Projections
    accountById,
    categoryById,
    selectedAccount,
    filteredCategories,
    resolveTxCategory,
    splitSummary,
    recurringPresets,
    homeCurrencyMeta,
    totalsByCurrency,
    hasMultiCurrencyBalances,
    combinedHomeBalance,
    primaryBalanceEntry,
    secondaryBalanceEntries,
    currencySymbol,
    formattedDisplayAmount,
    amountFontSizeClass,
    shortcutEndpointUrl,
    personalShortcutUrl,
    // Handlers
    handleDigitPress,
    handleQuickAddAmount,
    handleSelectKeypadAccount,
    handleApplyPreset,
    handleSwapTransferAccounts,
    handleEntryTypeChange,
    submitTransaction,
    deleteTransaction,
    openEditTransactionModal,
    clearSingleSplit,
    clearPersonSplits,
    recordSettlement,
    settlePersonSplits,
    saveEditedTransaction,
    saveAccount,
    deleteAccount,
    saveCategory,
    deleteCategory,
    regenerateShortcutToken,
    copyToClipboard,
    installAppleShortcut,
    handleSignOut,
    openStatementModal,
    openNewAccountModal,
    openEditAccountModal,
    openNewCategoryModal,
    openEditCategoryModal
  };
}
