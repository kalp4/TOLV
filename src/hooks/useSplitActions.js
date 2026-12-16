import { useCallback, useMemo } from 'react';
import { formatCurrencyAmount, normalizeCurrencyCode, roundForCurrency } from '../currencies';
import {
  allocatePersonSettlement,
  computeClearedMyShare,
  computeSplitSummary,
  parseNoteTags
} from '../analytics';
import { applyChanges, insertTransactionSorted, newEntryId, walletChanges } from '../ledger';
import { compactOutboxOps, createOutboxOp, getPendingEntitySets, readUserOutbox } from '../outbox';
import { playError, playSuccess, playUndo } from '../sounds';
import { buildIsoTimestampForDate, getTodayDateString } from './workspaceHelpers';

/**
 * Manages split summary projections, FIFO/single split settlements,
 * and Undo-able split share clearing queued through the offline outbox.
 */
export function useSplitActions({
  userId,
  accounts,
  accountById,
  transactions,
  homeCurrency,
  fxRatesState,
  outboxActiveOpIdRef,
  mutateOutbox,
  enqueueOutboxOp,
  scheduleOutboxDrain,
  broadcastSyncEvent,
  dataVersionRef,
  setAccounts,
  setTransactions,
  setEditingTransaction,
  setToast,
  showToast,
  undoSyncDelayMs = 4200
}) {
  const splitSummary = useMemo(
    () => computeSplitSummary(transactions, accounts, homeCurrency, fxRatesState?.rates),
    [transactions, accounts, homeCurrency, fxRatesState?.rates]
  );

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
    [enqueueOutboxOp, dataVersionRef, setTransactions, setEditingTransaction]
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
        delayMs: undoSyncDelayMs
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
      setToast,
      showToast,
      mutateOutbox,
      broadcastSyncEvent,
      dataVersionRef,
      setTransactions,
      setEditingTransaction,
      scheduleOutboxDrain,
      undoSyncDelayMs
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
      setEditingTransaction,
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

  return {
    splitSummary,
    updateSplitShares,
    clearSingleSplit,
    clearPersonSplits,
    recordSettlement,
    settlePersonSplits
  };
}
