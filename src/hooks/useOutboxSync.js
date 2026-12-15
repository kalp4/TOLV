import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import { OFFLINE_QUEUE_KEY, SYNC_CHANNEL_NAME, SYNC_OUTBOX_KEY } from '../constants';
import { newEntryId, sendOutboxOp, walletChanges } from '../ledger';
import {
  compactOutboxOps,
  computeNextBackoffMs,
  createOutboxOp,
  getPendingEntitySets,
  getSoonestPendingWakeupMs,
  isPermanentSyncError,
  pickNextReadyOp,
  readUserOutbox,
  writeUserOutbox
} from '../outbox';
import { notifySwReloadReady } from './workspaceHelpers';

export function useOutboxSync({
  userId,
  mountedRef,
  dataVersionRef,
  committedEpochRef,
  syncHandlersRef,
  onOpCommittedRef,
  onPermanentErrorRef,
  onSiblingSyncRef,
  onStorageKeySyncRef
}) {
  const [outbox, setOutboxState] = useState(() => {
    try {
      return readUserOutbox(userId);
    } catch {
      return [];
    }
  });
  const outboxRef = useRef(outbox);
  const outboxActiveOpIdRef = useRef(null);
  const outboxWakeTimerRef = useRef(null);
  const flushingOutboxRef = useRef(null);
  const tabIdRef = useRef(newEntryId());
  const syncChannelRef = useRef(null);

  useEffect(() => {
    outboxRef.current = outbox;
  }, [outbox]);

  const broadcastSyncEvent = useCallback(
    (type, extra = {}) => {
      try {
        syncChannelRef.current?.postMessage({
          type,
          userId,
          senderId: tabIdRef.current,
          ts: Date.now(),
          ...extra
        });
      } catch {}
    },
    [userId]
  );

  const mutateOutbox = useCallback(
    (transform) => {
      const nextUserOps = transform(readUserOutbox(userId));
      writeUserOutbox(userId, nextUserOps);
      outboxRef.current = nextUserOps;
      setOutboxState(nextUserOps);
      return nextUserOps;
    },
    [userId]
  );

  const withUserLedgerLock = useCallback(
    (task) => (navigator.locks?.request ? navigator.locks.request(`tolv-sync-${userId}`, task) : task()),
    [userId]
  );

  const flushOutboxRef = useRef(null);

  const scheduleOutboxDrain = useCallback(
    (delayMs = 0) => {
      clearTimeout(outboxWakeTimerRef.current);
      if (!userId || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
      outboxWakeTimerRef.current = setTimeout(() => {
        flushOutboxRef.current?.();
      }, Math.max(0, delayMs));
    },
    [userId]
  );

  const flushOutbox = useCallback(
    ({ ignoreBackoff = false, bypassUndoBuffer = false } = {}) => {
      if (flushingOutboxRef.current) return flushingOutboxRef.current;
      if (!userId || (typeof navigator !== 'undefined' && !navigator.onLine)) return Promise.resolve();
      const initialOps = readUserOutbox(userId);
      if (initialOps.length === 0) return Promise.resolve();

      if (ignoreBackoff) {
        mutateOutbox((ops) =>
          ops.map((op) => ({
            ...op,
            nextAttemptAt: 0,
            permanentError: false,
            ...(bypassUndoBuffer ? { notBefore: 0 } : {})
          }))
        );
      }

      const drain = async () => {
        const attemptedOpIds = new Set();
        const blockedWalletIds = new Set();
        const blockedEntityIds = new Set();
        let firstError = null;

        while (mountedRef.current && (typeof navigator === 'undefined' || navigator.onLine)) {
          const opsSnapshot = readUserOutbox(userId);
          const nextOp = pickNextReadyOp(opsSnapshot, {
            now: Date.now(),
            attemptedOpIds,
            blockedWalletIds,
            blockedEntityIds
          });
          if (!nextOp) break;

          attemptedOpIds.add(nextOp.opId);
          outboxActiveOpIdRef.current = nextOp.opId;
          try {
            await sendOutboxOp(
              supabase,
              nextOp,
              (checkpointed) =>
                mutateOutbox((items) =>
                  items.map((item) => (item.opId === nextOp.opId ? { ...item, ...checkpointed } : item))
                ),
              {
                syncThemePrefs: (snap) => syncHandlersRef.current?.syncThemePrefs?.(snap),
                syncCurrencyPrefs: (snap) => syncHandlersRef.current?.syncCurrencyPrefs?.(snap)
              }
            );

            const remainingOps = mutateOutbox((items) => items.filter((item) => item.opId !== nextOp.opId));
            committedEpochRef.current += 1;
            dataVersionRef.current += 1;

            const pendingSets = getPendingEntitySets(remainingOps);
            onOpCommittedRef.current?.(nextOp, remainingOps, pendingSets);
            broadcastSyncEvent('outbox_updated');
          } catch (error) {
            firstError ||= error;
            const permanent = isPermanentSyncError(error);
            const nextRetry = (nextOp.retryCount || 0) + 1;
            const backoffMs = computeNextBackoffMs(nextOp.retryCount || 0);
            mutateOutbox((items) =>
              items.map((item) =>
                item.opId === nextOp.opId
                  ? {
                      ...item,
                      retryCount: nextRetry,
                      nextAttemptAt: permanent ? 0 : Date.now() + backoffMs,
                      lastError: String(error?.message || 'Sync failed'),
                      permanentError: permanent
                    }
                  : item
              )
            );
            if (nextOp.action === 'insert_tx') {
              for (const [wid] of walletChanges(nextOp.payload || {})) blockedWalletIds.add(wid);
              if (nextOp.payload?.id) blockedEntityIds.add(nextOp.payload.id);
            } else if (nextOp.action === 'update_tx' || nextOp.action === 'delete_tx') {
              const deltaList = nextOp.action === 'update_tx' ? nextOp.balanceDeltas : nextOp.reversalDeltas;
              for (const [wid] of deltaList || []) blockedWalletIds.add(wid);
              if (nextOp.txId) blockedEntityIds.add(nextOp.txId);
            } else if (nextOp.action === 'patch_tx_shares') {
              for (const u of nextOp.updates || []) if (u?.txId) blockedEntityIds.add(u.txId);
            } else if (nextOp.action === 'upsert_wallet' || nextOp.action === 'delete_wallet') {
              blockedWalletIds.add(nextOp.walletId);
              blockedEntityIds.add(nextOp.walletId);
            } else if (nextOp.action === 'upsert_category' || nextOp.action === 'delete_category') {
              blockedEntityIds.add(nextOp.categoryId);
            }
            if (permanent && mountedRef.current) {
              onPermanentErrorRef.current?.(String(error?.message || 'Unable to sync pending change'));
            }
          } finally {
            outboxActiveOpIdRef.current = null;
          }
        }

        const leftover = readUserOutbox(userId);
        const wakeupMs = getSoonestPendingWakeupMs(leftover);
        if (wakeupMs !== null && mountedRef.current && (typeof navigator === 'undefined' || navigator.onLine)) {
          scheduleOutboxDrain(wakeupMs);
        }

        if (firstError) throw firstError;
      };

      const syncWork = withUserLedgerLock(drain);
      flushingOutboxRef.current = syncWork.finally(() => {
        outboxActiveOpIdRef.current = null;
        flushingOutboxRef.current = null;
        notifySwReloadReady();
      });
      return flushingOutboxRef.current;
    },
    [
      userId,
      mountedRef,
      mutateOutbox,
      withUserLedgerLock,
      syncHandlersRef,
      committedEpochRef,
      dataVersionRef,
      onOpCommittedRef,
      onPermanentErrorRef,
      broadcastSyncEvent,
      scheduleOutboxDrain
    ]
  );

  useEffect(() => {
    flushOutboxRef.current = flushOutbox;
  }, [flushOutbox]);

  const enqueueOutboxOp = useCallback(
    (opInput, { wakeDelayMs = null } = {}) => {
      const op = createOutboxOp({ userId, ...opInput });
      mutateOutbox((ops) => compactOutboxOps(ops, op, { activeOpId: outboxActiveOpIdRef.current }));
      dataVersionRef.current += 1;
      broadcastSyncEvent('outbox_updated');
      const delay = wakeDelayMs !== null ? wakeDelayMs : op.notBefore ? Math.max(0, op.notBefore - Date.now()) : 0;
      scheduleOutboxDrain(delay);
      return op;
    },
    [userId, mutateOutbox, dataVersionRef, broadcastSyncEvent, scheduleOutboxDrain]
  );

  useEffect(() => {
    const handleStorageSync = (event) => {
      if (onStorageKeySyncRef.current?.(event)) return;
      if (event.key !== SYNC_OUTBOX_KEY && event.key !== OFFLINE_QUEUE_KEY) return;
      try {
        const nextOps = readUserOutbox(userId);
        outboxRef.current = nextOps;
        setOutboxState(nextOps);
      } catch {}
    };

    let channel = null;
    if (typeof BroadcastChannel !== 'undefined' && userId) {
      try {
        channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
        syncChannelRef.current = channel;
        channel.onmessage = (event) => {
          const msg = event?.data;
          if (!msg || msg.userId !== userId || msg.senderId === tabIdRef.current) return;
          if (msg.type === 'outbox_updated' || msg.type === 'workspace_synced') {
            const nextOps = readUserOutbox(userId);
            outboxRef.current = nextOps;
            setOutboxState(nextOps);
            onSiblingSyncRef.current?.(nextOps);
          }
        };
      } catch {
        syncChannelRef.current = null;
      }
    }

    window.addEventListener('storage', handleStorageSync);
    return () => {
      window.removeEventListener('storage', handleStorageSync);
      if (channel) {
        try { channel.close(); } catch {}
        if (syncChannelRef.current === channel) syncChannelRef.current = null;
      }
      clearTimeout(outboxWakeTimerRef.current);
    };
  }, [userId, onSiblingSyncRef, onStorageKeySyncRef]);

  return {
    outbox,
    outboxRef,
    outboxActiveOpIdRef,
    flushingOutboxRef,
    broadcastSyncEvent,
    mutateOutbox,
    scheduleOutboxDrain,
    flushOutbox,
    enqueueOutboxOp
  };
}
