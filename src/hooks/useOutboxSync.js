import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import { OFFLINE_QUEUE_KEY, SYNC_CHANNEL_NAME, SYNC_OUTBOX_KEY } from '../constants';
import { newEntryId, sendOutboxOp, walletChanges } from '../ledger';
import {
  IN_FLIGHT_LEASE_MS,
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
  const prevUserIdRef = useRef(userId);
  const activeUserIdRef = useRef(userId);
  const outboxActiveOpIdRef = useRef(null);
  const outboxWakeTimerRef = useRef(null);
  const flushingOutboxRef = useRef(null);
  const pendingForceFlushRef = useRef(null);
  const tabIdRef = useRef(newEntryId());
  const syncChannelRef = useRef(null);

  useEffect(() => {
    outboxRef.current = outbox;
  }, [outbox]);

  useEffect(() => {
    if (prevUserIdRef.current === userId) return;
    prevUserIdRef.current = userId;
    activeUserIdRef.current = userId;
    clearTimeout(outboxWakeTimerRef.current);
    outboxWakeTimerRef.current = null;
    outboxActiveOpIdRef.current = null;
    flushingOutboxRef.current = null;
    pendingForceFlushRef.current = null;
    let nextOps = [];
    if (userId) {
      try {
        nextOps = readUserOutbox(userId);
      } catch {
        nextOps = [];
      }
    }
    outboxRef.current = nextOps;
    setOutboxState(nextOps);
  }, [userId]);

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
      if (activeUserIdRef.current === userId) {
        outboxRef.current = nextUserOps;
        setOutboxState(nextUserOps);
      }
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
      if (!userId || activeUserIdRef.current !== userId || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
      outboxWakeTimerRef.current = setTimeout(() => {
        flushOutboxRef.current?.();
      }, Math.max(0, delayMs));
    },
    [userId]
  );

  const flushOutbox = useCallback(
    ({ ignoreBackoff = false, bypassUndoBuffer = false } = {}) => {
      if (!userId || activeUserIdRef.current !== userId || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        return Promise.resolve();
      }

      if (ignoreBackoff || bypassUndoBuffer) {
        const currentOps = readUserOutbox(userId);
        if (currentOps.length > 0) {
          mutateOutbox((ops) =>
            ops.map((op) => ({
              ...op,
              ...(ignoreBackoff ? { nextAttemptAt: 0, permanentError: false } : {}),
              ...(bypassUndoBuffer ? { notBefore: 0 } : {})
            }))
          );
        }
      }

      if (flushingOutboxRef.current) {
        if (ignoreBackoff || bypassUndoBuffer) {
          const prev = pendingForceFlushRef.current;
          pendingForceFlushRef.current = {
            ignoreBackoff: Boolean(prev?.ignoreBackoff || ignoreBackoff),
            bypassUndoBuffer: Boolean(prev?.bypassUndoBuffer || bypassUndoBuffer)
          };
          const runFollowUp = () => {
            if (activeUserIdRef.current !== userId) return undefined;
            const nextOpts = pendingForceFlushRef.current;
            if (!nextOpts) return flushingOutboxRef.current || undefined;
            pendingForceFlushRef.current = null;
            return flushOutboxRef.current?.(nextOpts);
          };
          return flushingOutboxRef.current.then(runFollowUp, runFollowUp);
        }
        return flushingOutboxRef.current;
      }

      const initialOps = readUserOutbox(userId);
      if (initialOps.length === 0) return Promise.resolve();

      const drain = async () => {
        const attemptedOpIds = new Set();
        const blockedWalletIds = new Set();
        const blockedEntityIds = new Set();
        let firstError = null;

        while (
          mountedRef.current &&
          activeUserIdRef.current === userId &&
          (typeof navigator === 'undefined' || navigator.onLine)
        ) {
          const opsSnapshot = readUserOutbox(userId);
          const nextOp = pickNextReadyOp(opsSnapshot, {
            now: Date.now(),
            attemptedOpIds,
            blockedWalletIds,
            blockedEntityIds
          });
          if (!nextOp) break;

          const leaseUntil = Date.now() + IN_FLIGHT_LEASE_MS;
          const leasedOps = mutateOutbox((items) =>
            items.map((item) =>
              item.opId === nextOp.opId
                ? { ...item, inFlightBy: tabIdRef.current, inFlightUntil: leaseUntil }
                : item
            )
          );
          const activeOp = leasedOps.find((item) => item.opId === nextOp.opId);
          if (!activeOp) continue;

          const sentRev = activeOp.rev || 1;
          attemptedOpIds.add(activeOp.opId);
          outboxActiveOpIdRef.current = activeOp.opId;
          let leaseReleased = false;
          try {
            await sendOutboxOp(
              supabase,
              activeOp,
              (checkpointed) =>
                mutateOutbox((items) =>
                  items.map((item) => (item.opId === activeOp.opId ? { ...item, ...checkpointed } : item))
                ),
              {
                syncThemePrefs: (snap) => syncHandlersRef.current?.syncThemePrefs?.(snap),
                syncCurrencyPrefs: (snap) => syncHandlersRef.current?.syncCurrencyPrefs?.(snap)
              }
            );

            let sentWasSuperseded = false;
            const remainingOps = mutateOutbox((items) => {
              const next = [];
              for (const item of items) {
                if (item.opId !== activeOp.opId) {
                  next.push(item);
                  continue;
                }
                if ((item.rev || 1) > sentRev) {
                  sentWasSuperseded = true;
                  next.push({
                    ...item,
                    inFlightBy: null,
                    inFlightUntil: 0,
                    nextAttemptAt: 0
                  });
                }
              }
              return next;
            });
            leaseReleased = true;
            if (sentWasSuperseded) {
              attemptedOpIds.delete(activeOp.opId);
            }

            if (activeUserIdRef.current === userId) {
              committedEpochRef.current += 1;
              dataVersionRef.current += 1;

              const pendingSets = getPendingEntitySets(remainingOps);
              onOpCommittedRef.current?.(activeOp, remainingOps, pendingSets);
              broadcastSyncEvent('outbox_updated');
            }
          } catch (error) {
            firstError ||= error;
            const permanent = isPermanentSyncError(error);
            const nextRetry = (activeOp.retryCount || 0) + 1;
            const backoffMs = computeNextBackoffMs(activeOp.retryCount || 0);
            mutateOutbox((items) =>
              items.map((item) =>
                item.opId === activeOp.opId
                  ? {
                      ...item,
                      inFlightBy: null,
                      inFlightUntil: 0,
                      retryCount: nextRetry,
                      nextAttemptAt: permanent ? 0 : Date.now() + backoffMs,
                      lastError: String(error?.message || 'Sync failed'),
                      permanentError: permanent
                    }
                  : item
              )
            );
            leaseReleased = true;
            if (activeOp.action === 'insert_tx') {
              for (const [wid] of walletChanges(activeOp.payload || {})) blockedWalletIds.add(wid);
              if (activeOp.payload?.id) blockedEntityIds.add(activeOp.payload.id);
            } else if (activeOp.action === 'update_tx' || activeOp.action === 'delete_tx') {
              const deltaList = activeOp.action === 'update_tx' ? activeOp.balanceDeltas : activeOp.reversalDeltas;
              for (const [wid] of deltaList || []) blockedWalletIds.add(wid);
              if (activeOp.txId) blockedEntityIds.add(activeOp.txId);
            } else if (activeOp.action === 'patch_tx_shares') {
              for (const u of activeOp.updates || []) if (u?.txId) blockedEntityIds.add(u.txId);
            } else if (activeOp.action === 'upsert_wallet' || activeOp.action === 'delete_wallet') {
              blockedWalletIds.add(activeOp.walletId);
              blockedEntityIds.add(activeOp.walletId);
            } else if (activeOp.action === 'upsert_category' || activeOp.action === 'delete_category') {
              blockedEntityIds.add(activeOp.categoryId);
            }
            if (permanent && mountedRef.current && activeUserIdRef.current === userId) {
              onPermanentErrorRef.current?.(String(error?.message || 'Unable to sync pending change'));
            }
          } finally {
            if (!leaseReleased) {
              try {
                mutateOutbox((items) =>
                  items.map((item) =>
                    item.opId === activeOp.opId
                      ? { ...item, inFlightBy: null, inFlightUntil: 0 }
                      : item
                  )
                );
              } catch {}
            }
            if (activeUserIdRef.current === userId) {
              outboxActiveOpIdRef.current = null;
            }
          }
        }

        if (activeUserIdRef.current === userId) {
          const leftover = readUserOutbox(userId);
          const wakeupMs = getSoonestPendingWakeupMs(leftover);
          if (wakeupMs !== null && mountedRef.current && (typeof navigator === 'undefined' || navigator.onLine)) {
            scheduleOutboxDrain(wakeupMs);
          }
        }

        if (firstError) throw firstError;
      };

      const syncWork = withUserLedgerLock(drain);
      const flushPromise = syncWork.finally(() => {
        if (flushingOutboxRef.current === flushPromise) {
          outboxActiveOpIdRef.current = null;
          flushingOutboxRef.current = null;
        }
        notifySwReloadReady();
      });
      flushingOutboxRef.current = flushPromise;
      return flushPromise;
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
      if (activeUserIdRef.current !== userId) return;
      try {
        const nextOps = readUserOutbox(userId);
        outboxRef.current = nextOps;
        setOutboxState(nextOps);
        onSiblingSyncRef.current?.(nextOps);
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
    withUserLedgerLock,
    scheduleOutboxDrain,
    flushOutbox,
    enqueueOutboxOp
  };
}
