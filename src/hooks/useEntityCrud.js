import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  applyChanges,
  insertTransactionSorted,
  newEntryId,
  sortTransactionsDesc,
  walletChanges
} from '../ledger';
import { getPendingEntitySets, readUserOutbox } from '../outbox';
import {
  DEFAULT_RATES_USD,
  convertCurrencyAmount,
  formatCurrencyAmount,
  getCurrencyMeta,
  normalizeCurrencyCode,
  roundForCurrency
} from '../currencies';
import {
  computeSplitShareFromPreset,
  formatDayGroupLabel,
  formatNoteWithSplitTag,
  formatTransferNote,
  isSettlementTx,
  roundMoney
} from '../analytics';
import { playDelete, playError, playModalOpen, playSuccess, playUndo } from '../sounds';
import { buildIsoTimestampForDate, formatLocalDate, getTodayDateString } from './workspaceHelpers';

/**
 * Owns transaction, account/wallet, and category CRUD mutations plus
 * multi-currency wallet balance projections.
 */
export function useEntityCrud({
  userId,
  dataVersionRef,
  outboxActiveOpIdRef,
  txHasToAmountColumnRef,
  mutateOutbox,
  enqueueOutboxOp,
  scheduleOutboxDrain,
  broadcastSyncEvent,
  accounts,
  setAccounts,
  categories,
  setCategories,
  transactions,
  setTransactions,
  homeCurrency,
  setWalletCurrencies,
  currencySnapshotRef,
  fxRatesState,
  scheduleCloudCurrencyPush,
  accountById,
  splitSummary,
  activityAccountFilter,
  setActivityAccountFilter,
  keypad,
  setToast,
  showToast,
  accountDraft,
  setAccountDraft,
  categoryDraft,
  setCategoryDraft,
  setEditingTransaction,
  setPendingDeleteId,
  undoSyncDelayMs = 4200
}) {
  const isSubmittingTxRef = useRef(false);

  const {
    entryType,
    amountStr,
    transferReceiveAmount,
    entryDate,
    selectedAccountId,
    setSelectedAccountId,
    destinationAccountId: effectiveDestinationAccountId,
    setDestinationAccountId,
    selectedCategoryId: effectiveSelectedCategoryId,
    note,
    splitConfig,
    resetKeypadAfterSubmit
  } = keypad;

  // Keep latest keypad draft fields in a ref so submitTransaction and deleteAccount
  // keep stable callback identities while typing digits or editing notes.
  const latestKeypadRef = useRef({
    entryType,
    amountStr,
    transferReceiveAmount,
    entryDate,
    selectedAccountId,
    effectiveDestinationAccountId,
    effectiveSelectedCategoryId,
    note,
    splitConfig
  });
  useEffect(() => {
    latestKeypadRef.current = {
      entryType,
      amountStr,
      transferReceiveAmount,
      entryDate,
      selectedAccountId,
      effectiveDestinationAccountId,
      effectiveSelectedCategoryId,
      note,
      splitConfig
    };
  }, [
    entryType,
    amountStr,
    transferReceiveAmount,
    entryDate,
    selectedAccountId,
    effectiveDestinationAccountId,
    effectiveSelectedCategoryId,
    note,
    splitConfig
  ]);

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

  const submitTransaction = useCallback(async () => {
    if (isSubmittingTxRef.current) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const {
      entryType: curType,
      amountStr: curAmountStr,
      transferReceiveAmount: curRecvStr,
      entryDate: curDate,
      selectedAccountId: curAcctId,
      effectiveDestinationAccountId: curDestAcctId,
      effectiveSelectedCategoryId: curCatId,
      note: curNote,
      splitConfig: curSplitConfig
    } = latestKeypadRef.current;

    if (!curAcctId) {
      playError();
      showToast('Create an account first.');
      setAccountDraft({ mode: 'create' });
      return;
    }
    if (curType === 'transfer' && (!curDestAcctId || curDestAcctId === curAcctId)) {
      playError();
      showToast('Select two distinct accounts.');
      return;
    }

    const sourceAccountObj = accountById.get(curAcctId);
    const destAccountObj = accountById.get(curDestAcctId);
    const txCurrency = normalizeCurrencyCode(sourceAccountObj?.currency || homeCurrency, homeCurrency);
    const destCurrency = destAccountObj
      ? normalizeCurrencyCode(destAccountObj.currency || homeCurrency, txCurrency)
      : txCurrency;
    const numericAmount = roundForCurrency(parseFloat(curAmountStr), txCurrency);
    if (!numericAmount || numericAmount <= 0) {
      playError();
      showToast('Enter an amount greater than 0.');
      return;
    }
    const isCrossCurrencyTransfer =
      curType === 'transfer' && Boolean(destAccountObj) && txCurrency !== destCurrency;

    let receiveAmt = numericAmount;
    if (isCrossCurrencyTransfer) {
      const manualVal = parseFloat(curRecvStr);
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
    if (curType === 'expense' && curSplitConfig.enabled) {
      splitCheck = computeSplitShareFromPreset(numericAmount, curSplitConfig, txCurrency);
      if (splitCheck.invalid) {
        playError();
        showToast(`Enter your share (< ${formatCurrencyAmount(numericAmount, txCurrency)}).`);
        return;
      }
    }

    isSubmittingTxRef.current = true;
    const id = newEntryId();
    const trimmedNote = curNote.trim();
    const baseNote = isCrossCurrencyTransfer
      ? formatTransferNote(trimmedNote, receiveAmt)
      : trimmedNote;
    const formattedNote = splitCheck.isSplit
      ? formatNoteWithSplitTag(baseNote, curSplitConfig.splitWith)
      : baseNote;
    const insertPayload = {
      id,
      user_id: userId,
      wallet_id: curAcctId,
      to_wallet_id: curType === 'transfer' ? curDestAcctId : null,
      category_id: curType === 'transfer' ? null : curCatId || null,
      type: curType,
      amount: numericAmount,
      ...(isCrossCurrencyTransfer && txHasToAmountColumnRef.current ? { to_amount: receiveAmt } : {}),
      ...(splitCheck.isSplit ? { my_share: splitCheck.myShare } : {}),
      note: formattedNote,
      source: 'app',
      created_at: buildIsoTimestampForDate(curDate)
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

    const backdated = curDate && curDate !== getTodayDateString();
    resetKeypadAfterSubmit();
    playSuccess(curType);
    isSubmittingTxRef.current = false;

    if (!navigator.onLine) {
      showToast('Saved offline · Queued for sync');
      return;
    }

    const prefix = curType === 'income' ? '+' : curType === 'expense' ? '-' : '⇄ ';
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
    accountById,
    homeCurrency,
    fxRatesState?.rates,
    txHasToAmountColumnRef,
    enqueueOutboxOp,
    dataVersionRef,
    setTransactions,
    setAccounts,
    setAccountDraft,
    resetKeypadAfterSubmit,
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
            notBefore: Date.now() + undoSyncDelayMs
          },
          { wakeDelayMs: undoSyncDelayMs }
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
      setToast,
      showToast,
      dataVersionRef,
      setTransactions,
      setAccounts,
      setEditingTransaction,
      mutateOutbox,
      broadcastSyncEvent,
      scheduleOutboxDrain,
      txHasToAmountColumnRef,
      undoSyncDelayMs
    ]
  );

  const openEditTransactionModal = useCallback(
    (tx) => {
      playModalOpen();
      setPendingDeleteId(null);
      setEditingTransaction(tx);
    },
    [setPendingDeleteId, setEditingTransaction]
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
      setEditingTransaction,
      showToast
    ]
  );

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
      setSelectedAccountId,
      setAccountDraft,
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

      const {
        selectedAccountId: curSelectedId,
        effectiveDestinationAccountId: curDestId
      } = latestKeypadRef.current;
      const nextSelected = curSelectedId === id ? remaining[0]?.id || '' : curSelectedId;
      if (curSelectedId === id) setSelectedAccountId(nextSelected);
      if (curDestId === id) {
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
      setSelectedAccountId,
      setDestinationAccountId,
      activityAccountFilter,
      setActivityAccountFilter,
      accountDraft,
      setAccountDraft,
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
    [categories, userId, enqueueOutboxOp, setCategories, setCategoryDraft, showToast]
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
    [enqueueOutboxOp, setCategories, setTransactions, categoryDraft, setCategoryDraft, showToast]
  );

  return {
    isSubmittingTxRef,
    homeCurrencyMeta,
    totalsByCurrency,
    hasMultiCurrencyBalances,
    combinedHomeBalance,
    primaryBalanceEntry,
    secondaryBalanceEntries,
    currencySymbol,
    submitTransaction,
    deleteTransaction,
    openEditTransactionModal,
    saveEditedTransaction,
    saveAccount,
    deleteAccount,
    saveCategory,
    deleteCategory
  };
}
