import { OFFLINE_QUEUE_KEY, SYNC_OUTBOX_KEY } from './constants.js';
import { roundMoney } from './analytics.js';
import { applyChanges, insertTransactionSorted, newEntryId, sortTransactionsDesc, walletChanges } from './ledger.js';

const PERMANENT_SQLSTATE_RE = /^[0-9A-Z]{5}$/;
const PGRST_CODE_RE = /^PGRST\d{3}$/;
const TRANSIENT_PGRST_CODES = new Set(['PGRST000', 'PGRST001', 'PGRST002', 'PGRST003']);
export const IN_FLIGHT_LEASE_MS = 45_000;

function roundOutboxMoney(value) {
  return roundMoney(value, 3);
}

function getStorage(storage) {
  if (storage) return storage;
  if (typeof localStorage !== 'undefined') return localStorage;
  return null;
}

function mergeDeltaPairs(basePairs = [], extraPairs = []) {
  const byWallet = new Map();
  for (const [walletId, delta] of basePairs) {
    if (!walletId) continue;
    const next = roundOutboxMoney((byWallet.get(walletId) || 0) + (Number(delta) || 0));
    if (next === 0) byWallet.delete(walletId);
    else byWallet.set(walletId, next);
  }
  for (const [walletId, delta] of extraPairs) {
    if (!walletId) continue;
    const next = roundOutboxMoney((byWallet.get(walletId) || 0) + (Number(delta) || 0));
    if (next === 0) byWallet.delete(walletId);
    else byWallet.set(walletId, next);
  }
  return [...byWallet.entries()];
}

export function isLockedOp(op, activeOpId = null, now = Date.now()) {
  if (!op) return false;
  if (activeOpId && op.opId === activeOpId) return true;
  if (Number(op.inFlightUntil) > now) return true;
  if (
    (op.action === 'insert_tx' || op.action === 'update_tx' || op.action === 'delete_tx') &&
    (op.balancesBefore ||
      op.updatedOnServer ||
      op.deletedOnServer ||
      op.parentCommitted ||
      (Array.isArray(op.appliedWallets) && op.appliedWallets.length > 0))
  ) {
    return true;
  }
  return false;
}

export function computeNextBackoffMs(retryCount = 0) {
  const step = Math.max(0, Math.min(6, Number(retryCount) || 0));
  return Math.min(60_000, 1000 * 2 ** step);
}

export function isPermanentSyncError(error) {
  if (!error) return false;
  const code = String(error.code || '').trim();
  if (PERMANENT_SQLSTATE_RE.test(code)) {
    // 40001 serialization_failure / 40P01 deadlock_detected are transient and should retry.
    return code !== '40001' && code !== '40P01';
  }
  if (PGRST_CODE_RE.test(code)) {
    return !TRANSIENT_PGRST_CODES.has(code);
  }
  const status = Number(error.status || error.statusCode || 0);
  if (status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429) {
    return true;
  }
  return false;
}

function migrateLegacyEntries(storage) {
  let rawLegacy = null;
  try {
    rawLegacy = storage.getItem(OFFLINE_QUEUE_KEY);
  } catch {
    return [];
  }
  if (!rawLegacy) return [];

  let parsed = null;
  try {
    parsed = JSON.parse(rawLegacy);
  } catch {
    try { storage.removeItem(OFFLINE_QUEUE_KEY); } catch {}
    return [];
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    try { storage.removeItem(OFFLINE_QUEUE_KEY); } catch {}
    return [];
  }

  const migrated = [];
  for (const legacy of parsed) {
    if (!legacy?.payload?.user_id) continue;
    const id = legacy.payload.id || newEntryId();
    migrated.push({
      opId: legacy.tempId || `op-${id}`,
      userId: legacy.payload.user_id,
      action: 'insert_tx',
      entityId: id,
      legacyTempId: legacy.tempId || null,
      payload: { ...legacy.payload, id },
      ...(legacy.balancesBefore ? { balancesBefore: legacy.balancesBefore } : {}),
      ...(Array.isArray(legacy.appliedWallets) ? { appliedWallets: legacy.appliedWallets } : {}),
      ...(Array.isArray(legacy.relinkSettlementIds) ? { relinkSettlementIds: legacy.relinkSettlementIds } : {}),
      createdAt: Date.now(),
      notBefore: 0,
      retryCount: 0,
      nextAttemptAt: 0,
      lastError: '',
      permanentError: false
    });
  }

  try { storage.removeItem(OFFLINE_QUEUE_KEY); } catch {}
  return migrated;
}

export function readAllOutbox(storageArg = null) {
  const storage = getStorage(storageArg);
  if (!storage) return [];

  let current = [];
  try {
    const raw = storage.getItem(SYNC_OUTBOX_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) current = parsed.filter((item) => item && item.opId && item.action && item.userId);
    }
  } catch {
    current = [];
  }

  const migrated = migrateLegacyEntries(storage);
  if (migrated.length > 0) {
    const existingIds = new Set(current.map((item) => item.opId));
    const additions = migrated.filter((item) => !existingIds.has(item.opId));
    if (additions.length > 0) {
      const combined = [...current, ...additions];
      try { storage.setItem(SYNC_OUTBOX_KEY, JSON.stringify(combined)); } catch {}
      return combined;
    }
  }

  return current;
}

export function readUserOutbox(userId, storageArg = null) {
  if (!userId) return [];
  return readAllOutbox(storageArg).filter((item) => item.userId === userId);
}

export function writeUserOutbox(userId, nextUserOps, storageArg = null) {
  const storage = getStorage(storageArg);
  if (!storage || !userId) return nextUserOps;
  const all = readAllOutbox(storage);
  const others = all.filter((item) => item.userId !== userId);
  storage.setItem(SYNC_OUTBOX_KEY, JSON.stringify([...others, ...nextUserOps]));
  return nextUserOps;
}

export function createOutboxOp({
  userId,
  action,
  entityId,
  notBefore = 0,
  ...rest
}) {
  return {
    opId: newEntryId(),
    rev: 1,
    userId,
    action,
    entityId: entityId || 'prefs',
    createdAt: Date.now(),
    notBefore,
    retryCount: 0,
    nextAttemptAt: 0,
    lastError: '',
    permanentError: false,
    ...rest
  };
}

export function getOutboxOpToken(op) {
  return `${op?.opId || ''}:${op?.rev || 1}`;
}

export function getPendingEntitySets(ops = []) {
  const pendingTxIds = new Set();
  const pendingWalletIds = new Set();
  const pendingCategoryIds = new Set();

  for (const op of ops) {
    if (!op) continue;
    if (op.action === 'insert_tx' && op.payload?.id) pendingTxIds.add(op.payload.id);
    else if (op.action === 'update_tx' && op.txId) pendingTxIds.add(op.txId);
    else if (op.action === 'patch_tx_shares' && Array.isArray(op.updates)) {
      for (const u of op.updates) if (u?.txId) pendingTxIds.add(u.txId);
    } else if (op.action === 'upsert_wallet' && op.walletId) pendingWalletIds.add(op.walletId);
    else if (op.action === 'upsert_category' && op.categoryId) pendingCategoryIds.add(op.categoryId);
  }
  return { pendingTxIds, pendingWalletIds, pendingCategoryIds };
}

/**
 * Compacts a newly enqueued mutation against queued (not yet in-flight) operations
 * for the same entity so redundant server round-trips are eliminated and local cancellations
 * (e.g. create -> delete offline) never touch the network.
 */
export function compactOutboxOps(existingOps, incomingOp, { activeOpId = null, now = Date.now() } = {}) {
  const ops = existingOps.map((op) => ({ ...op }));

  if (incomingOp.action === 'update_tx') {
    const targetId = incomingOp.txId;
    const queuedInsertIdx = ops.findIndex(
      (op) => op.action === 'insert_tx' && op.payload?.id === targetId && !isLockedOp(op, activeOpId, now)
    );
    if (queuedInsertIdx !== -1) {
      const target = ops[queuedInsertIdx];
      ops[queuedInsertIdx] = {
        ...target,
        rev: (target.rev || 1) + 1,
        payload: { ...target.payload, ...incomingOp.fields },
        retryCount: 0,
        nextAttemptAt: 0,
        lastError: '',
        permanentError: false
      };
      return ops;
    }

    const queuedUpdateIdx = ops.findIndex(
      (op) => op.action === 'update_tx' && op.txId === targetId && !isLockedOp(op, activeOpId, now)
    );
    if (queuedUpdateIdx !== -1) {
      const target = ops[queuedUpdateIdx];
      const prevRev = target.rev || 1;
      const nextRev = prevRev + 1;
      const prevRevDeltas = target.revDeltas
        ? { ...target.revDeltas }
        : { [prevRev]: Array.isArray(target.balanceDeltas) ? target.balanceDeltas : [] };
      prevRevDeltas[nextRev] = Array.isArray(incomingOp.balanceDeltas) ? incomingOp.balanceDeltas : [];
      ops[queuedUpdateIdx] = {
        ...target,
        rev: nextRev,
        fields: { ...target.fields, ...incomingOp.fields },
        balanceDeltas: mergeDeltaPairs(target.balanceDeltas, incomingOp.balanceDeltas),
        revDeltas: prevRevDeltas,
        retryCount: 0,
        nextAttemptAt: 0,
        lastError: '',
        permanentError: false
      };
      // Drop any earlier queued patch_tx_shares for this txId since fields now holds the latest my_share.
      return stripTxFromSharePatches(ops, targetId, activeOpId, now);
    }

    return [...stripTxFromSharePatches(ops, targetId, activeOpId, now), incomingOp];
  }

  if (incomingOp.action === 'delete_tx') {
    const targetId = incomingOp.txId;
    const queuedInsertIdx = ops.findIndex(
      (op) => op.action === 'insert_tx' && op.payload?.id === targetId && !isLockedOp(op, activeOpId, now)
    );
    if (queuedInsertIdx !== -1) {
      ops.splice(queuedInsertIdx, 1);
      const cleaned = stripTxFromSharePatches(ops, targetId, activeOpId, now).map((op) => {
        if (op.action === 'insert_tx' && op.payload?.split_parent_id === targetId && !isLockedOp(op, activeOpId, now)) {
          return { ...op, payload: { ...op.payload, split_parent_id: null } };
        }
        return op;
      });
      return cleaned;
    }

    const droppedUpdateOps = [];
    let droppedUpdateDeltas = [];
    let droppedUpdateOp = null;
    const remaining = [];
    for (const op of stripTxFromSharePatches(ops, targetId, activeOpId, now)) {
      if (op.action === 'update_tx' && op.txId === targetId && !isLockedOp(op, activeOpId, now)) {
        droppedUpdateDeltas = mergeDeltaPairs(droppedUpdateDeltas, op.balanceDeltas);
        droppedUpdateOps.push(op);
        droppedUpdateOp = droppedUpdateOp
          ? {
              ...op,
              fields: { ...droppedUpdateOp.fields, ...op.fields },
              balanceDeltas: droppedUpdateDeltas
            }
          : op;
        continue;
      }
      remaining.push(op);
    }

    const netServerReversal = mergeDeltaPairs(droppedUpdateDeltas, incomingOp.reversalDeltas);
    remaining.push({
      ...incomingOp,
      reversalDeltas: netServerReversal,
      ...(droppedUpdateOp
        ? {
            localReversalDeltas: incomingOp.reversalDeltas,
            compactedUpdateOp: droppedUpdateOp,
            ...(droppedUpdateOps.length > 1 ? { compactedUpdateOps: droppedUpdateOps } : {})
          }
        : {})
    });
    return remaining;
  }

  if (incomingOp.action === 'patch_tx_shares') {
    const leftover = [];
    for (const update of incomingOp.updates || []) {
      const insertIdx = ops.findIndex(
        (op) => op.action === 'insert_tx' && op.payload?.id === update.txId && !isLockedOp(op, activeOpId, now)
      );
      if (insertIdx !== -1) {
        const target = ops[insertIdx];
        const nextPayload = { ...target.payload };
        if (update.nextMyShare === null || update.nextMyShare === undefined) delete nextPayload.my_share;
        else nextPayload.my_share = update.nextMyShare;
        ops[insertIdx] = { ...target, rev: (target.rev || 1) + 1, payload: nextPayload };
        continue;
      }

      const updateIdx = ops.findIndex(
        (op) => op.action === 'update_tx' && op.txId === update.txId && !isLockedOp(op, activeOpId, now)
      );
      if (updateIdx !== -1) {
        const target = ops[updateIdx];
        const prevRev = target.rev || 1;
        const nextRev = prevRev + 1;
        const prevRevDeltas = target.revDeltas
          ? { ...target.revDeltas }
          : { [prevRev]: Array.isArray(target.balanceDeltas) ? target.balanceDeltas : [] };
        prevRevDeltas[nextRev] = [];
        ops[updateIdx] = {
          ...target,
          rev: nextRev,
          fields: { ...target.fields, my_share: update.nextMyShare },
          revDeltas: prevRevDeltas
        };
        continue;
      }

      leftover.push(update);
    }

    if (leftover.length === 0) return ops;

    // Coalesce into an existing queued patch_tx_shares if unlocked and sharing the same notBefore window.
    const existingBatchIdx = ops.findIndex(
      (op) =>
        op.action === 'patch_tx_shares' &&
        !isLockedOp(op, activeOpId, now) &&
        Boolean(op.notBefore) === Boolean(incomingOp.notBefore)
    );
    if (existingBatchIdx !== -1 && !incomingOp.notBefore) {
      const target = ops[existingBatchIdx];
      const byTxId = new Map((target.updates || []).map((u) => [u.txId, u]));
      for (const u of leftover) byTxId.set(u.txId, u);
      ops[existingBatchIdx] = {
        ...target,
        rev: (target.rev || 1) + 1,
        updates: [...byTxId.values()],
        retryCount: 0,
        nextAttemptAt: 0,
        lastError: '',
        permanentError: false
      };
      return ops;
    }

    return [...ops, { ...incomingOp, updates: leftover }];
  }

  if (incomingOp.action === 'upsert_wallet') {
    const idx = ops.findIndex(
      (op) => op.action === 'upsert_wallet' && op.walletId === incomingOp.walletId && !isLockedOp(op, activeOpId, now)
    );
    if (idx !== -1) {
      const target = ops[idx];
      ops[idx] = {
        ...target,
        rev: (target.rev || 1) + 1,
        fields: { ...target.fields, ...incomingOp.fields },
        isNew: Boolean(target.isNew),
        retryCount: 0,
        nextAttemptAt: 0,
        lastError: '',
        permanentError: false
      };
      return ops;
    }
    return [...ops, incomingOp];
  }

  if (incomingOp.action === 'delete_wallet') {
    const wid = incomingOp.walletId;
    const queuedNewIdx = ops.findIndex(
      (op) => op.action === 'upsert_wallet' && op.walletId === wid && op.isNew && !isLockedOp(op, activeOpId, now)
    );

    const nextOps = [];
    for (const op of ops) {
      if (isLockedOp(op, activeOpId, now)) {
        nextOps.push(op);
        continue;
      }
      if (op.action === 'upsert_wallet' && op.walletId === wid) continue;
      if (op.action === 'insert_tx' && op.payload?.wallet_id === wid) continue;
      if (op.action === 'insert_tx' && op.payload?.to_wallet_id === wid) {
        nextOps.push({ ...op, payload: { ...op.payload, to_wallet_id: null } });
        continue;
      }
      if ((op.action === 'update_tx' || op.action === 'delete_tx') && op.walletId === wid) continue;
      if (op.action === 'update_tx') {
        const clearsDest = op.fields?.to_wallet_id === wid;
        const hasBalanceDelta = Array.isArray(op.balanceDeltas) && op.balanceDeltas.some(([w]) => w === wid);
        const hasRevDelta =
          op.revDeltas &&
          Object.values(op.revDeltas).some((pairs) => Array.isArray(pairs) && pairs.some(([w]) => w === wid));
        if (clearsDest || hasBalanceDelta || hasRevDelta) {
          const nextFields = clearsDest
            ? {
                ...op.fields,
                to_wallet_id: null,
                ...(Object.prototype.hasOwnProperty.call(op.fields || {}, 'to_amount') ? { to_amount: null } : {})
              }
            : op.fields;
          const nextBalanceDeltas = Array.isArray(op.balanceDeltas)
            ? op.balanceDeltas.filter(([w]) => w !== wid)
            : op.balanceDeltas;
          const nextRevDeltas = op.revDeltas
            ? Object.fromEntries(
                Object.entries(op.revDeltas).map(([revKey, pairs]) => [
                  revKey,
                  Array.isArray(pairs) ? pairs.filter(([w]) => w !== wid) : pairs
                ])
              )
            : undefined;
          nextOps.push({
            ...op,
            fields: nextFields,
            balanceDeltas: nextBalanceDeltas,
            ...(nextRevDeltas ? { revDeltas: nextRevDeltas } : {})
          });
          continue;
        }
      }
      if (
        op.action === 'delete_tx' &&
        Array.isArray(op.reversalDeltas) &&
        op.reversalDeltas.some(([w]) => w === wid)
      ) {
        const nextReversalDeltas = op.reversalDeltas.filter(([w]) => w !== wid);
        const nextLocalReversals = Array.isArray(op.localReversalDeltas)
          ? op.localReversalDeltas.filter(([w]) => w !== wid)
          : undefined;
        nextOps.push({
          ...op,
          reversalDeltas: nextReversalDeltas,
          ...(nextLocalReversals ? { localReversalDeltas: nextLocalReversals } : {})
        });
        continue;
      }
      nextOps.push(op);
    }

    if (queuedNewIdx !== -1) return nextOps;
    return [...nextOps, incomingOp];
  }

  if (incomingOp.action === 'upsert_category') {
    const idx = ops.findIndex(
      (op) => op.action === 'upsert_category' && op.categoryId === incomingOp.categoryId && !isLockedOp(op, activeOpId, now)
    );
    if (idx !== -1) {
      const target = ops[idx];
      ops[idx] = {
        ...target,
        rev: (target.rev || 1) + 1,
        fields: { ...target.fields, ...incomingOp.fields },
        isNew: Boolean(target.isNew),
        retryCount: 0,
        nextAttemptAt: 0,
        lastError: '',
        permanentError: false
      };
      return ops;
    }
    return [...ops, incomingOp];
  }

  if (incomingOp.action === 'delete_category') {
    const cid = incomingOp.categoryId;
    const queuedNewIdx = ops.findIndex(
      (op) => op.action === 'upsert_category' && op.categoryId === cid && op.isNew && !isLockedOp(op, activeOpId, now)
    );

    const nextOps = [];
    for (const op of ops) {
      if (isLockedOp(op, activeOpId, now)) {
        nextOps.push(op);
        continue;
      }
      if (op.action === 'upsert_category' && op.categoryId === cid) continue;
      if (op.action === 'insert_tx' && op.payload?.category_id === cid) {
        nextOps.push({ ...op, payload: { ...op.payload, category_id: null } });
        continue;
      }
      if (op.action === 'update_tx' && op.fields?.category_id === cid) {
        nextOps.push({ ...op, fields: { ...op.fields, category_id: null } });
        continue;
      }
      nextOps.push(op);
    }

    if (queuedNewIdx !== -1) return nextOps;
    return [...nextOps, incomingOp];
  }

  if (incomingOp.action === 'sync_theme_prefs' || incomingOp.action === 'sync_currency_prefs') {
    const filtered = ops.filter((op) => !(op.action === incomingOp.action && !isLockedOp(op, activeOpId, now)));
    return [...filtered, incomingOp];
  }

  return [...ops, incomingOp];
}

function stripTxFromSharePatches(ops, txId, activeOpId, now = Date.now()) {
  const result = [];
  for (const op of ops) {
    if (op.action === 'patch_tx_shares' && !isLockedOp(op, activeOpId, now)) {
      const filteredUpdates = (op.updates || []).filter((u) => u.txId !== txId);
      if (filteredUpdates.length > 0) {
        result.push({ ...op, updates: filteredUpdates });
      }
      continue;
    }
    result.push(op);
  }
  return result;
}

/**
 * Overlays queued outbox operations cleanly on top of a server or cached snapshot
 * so background pulls never revert un-synced creates, edits, deletes, or split clears.
 */
export function applyOutboxOverlay(snapshot, ops = []) {
  const baseWallets = Array.isArray(snapshot?.wallets) ? snapshot.wallets : [];
  const baseCategories = Array.isArray(snapshot?.categories) ? snapshot.categories : [];
  const baseTransactions = Array.isArray(snapshot?.transactions) ? snapshot.transactions : [];

  let wallets = baseWallets.map((w) => ({ ...w }));
  let categories = baseCategories.map((c) => ({ ...c }));
  let transactions = baseTransactions.map((t) => ({ ...t }));

  const pendingTxIds = new Set();
  const pendingWalletIds = new Set();
  const pendingCategoryIds = new Set();

  if (!Array.isArray(ops) || ops.length === 0) {
    return {
      wallets,
      categories,
      transactions: sortTransactionsDesc(transactions),
      pendingTxIds,
      pendingWalletIds,
      pendingCategoryIds
    };
  }

  const serverTxIds = new Set(baseTransactions.map((tx) => tx.id));
  const legacyTempMap = new Map();
  for (const op of ops) {
    if (op.action === 'insert_tx' && op.legacyTempId && op.payload?.id) {
      legacyTempMap.set(op.legacyTempId, op.payload.id);
    }
  }
  if (legacyTempMap.size > 0) {
    transactions = transactions
      .filter((tx) => !legacyTempMap.has(tx.id))
      .map((tx) =>
        legacyTempMap.has(tx.split_parent_id)
          ? { ...tx, split_parent_id: legacyTempMap.get(tx.split_parent_id) }
          : tx
      );
  }

  for (const op of ops) {
    if (op.action === 'upsert_wallet') {
      const idx = wallets.findIndex((w) => w.id === op.walletId);
      pendingWalletIds.add(op.walletId);
      if (idx !== -1) {
        wallets[idx] = { ...wallets[idx], ...op.fields, pendingSync: true };
      } else {
        wallets.push({
          id: op.walletId,
          ...op.fields,
          created_at: new Date(op.createdAt || Date.now()).toISOString(),
          pendingSync: true
        });
      }
      continue;
    }

    if (op.action === 'delete_wallet') {
      wallets = wallets.filter((w) => w.id !== op.walletId);
      transactions = transactions
        .filter((tx) => tx.wallet_id !== op.walletId)
        .map((tx) => (tx.to_wallet_id === op.walletId ? { ...tx, to_wallet_id: null } : tx));
      continue;
    }

    if (op.action === 'upsert_category') {
      const idx = categories.findIndex((c) => c.id === op.categoryId);
      pendingCategoryIds.add(op.categoryId);
      if (idx !== -1) {
        categories[idx] = { ...categories[idx], ...op.fields, pendingSync: true };
      } else {
        categories.push({
          id: op.categoryId,
          ...op.fields,
          created_at: new Date(op.createdAt || Date.now()).toISOString(),
          pendingSync: true
        });
      }
      continue;
    }

    if (op.action === 'delete_category') {
      categories = categories.filter((c) => c.id !== op.categoryId);
      transactions = transactions.map((tx) =>
        tx.category_id === op.categoryId ? { ...tx, category_id: null } : tx
      );
      continue;
    }

    if (op.action === 'insert_tx' && op.payload?.id) {
      const txId = op.payload.id;
      pendingTxIds.add(txId);
      if (!serverTxIds.has(txId)) {
        const applied = new Set(op.appliedWallets || []);
        const pendingDeltas = new Map(
          walletChanges(op.payload).filter(([walletId]) => !applied.has(walletId))
        );
        wallets = applyChanges(wallets, pendingDeltas);
        const existingIdx = transactions.findIndex((tx) => tx.id === txId);
        const entry = { ...op.payload, pendingSync: true };
        if (existingIdx !== -1) {
          transactions[existingIdx] = entry;
        } else {
          transactions = insertTransactionSorted(transactions, entry);
        }
      }
      if (Array.isArray(op.relinkSettlementIds) && op.relinkSettlementIds.length > 0) {
        const relinkSet = new Set(op.relinkSettlementIds);
        transactions = transactions.map((tx) =>
          tx && relinkSet.has(tx.id) && tx.split_parent_id !== txId
            ? { ...tx, split_parent_id: txId }
            : tx
        );
      }
      continue;
    }

    if (op.action === 'update_tx' && op.txId) {
      pendingTxIds.add(op.txId);
      const idx = transactions.findIndex((tx) => tx.id === op.txId);
      if (idx !== -1) {
        transactions[idx] = { ...transactions[idx], ...op.fields, pendingSync: true };
      }
      if (Array.isArray(op.balanceDeltas) && op.balanceDeltas.length > 0) {
        const applied = new Set(op.appliedWallets || []);
        const pendingDeltas = new Map(op.balanceDeltas.filter(([walletId]) => !applied.has(walletId)));
        if (pendingDeltas.size > 0) {
          wallets = applyChanges(wallets, pendingDeltas);
        }
      }
      continue;
    }

    if (op.action === 'delete_tx' && op.txId) {
      const idx = transactions.findIndex((tx) => tx.id === op.txId);
      const applied = new Set(op.appliedWallets || []);
      const pendingReversals = Array.isArray(op.reversalDeltas)
        ? op.reversalDeltas.filter(([walletId]) => !applied.has(walletId))
        : [];
      if (idx !== -1) {
        transactions = transactions
          .filter((tx) => tx.id !== op.txId)
          .map((tx) => (tx.split_parent_id === op.txId ? { ...tx, split_parent_id: null } : tx));
        if (pendingReversals.length > 0) {
          wallets = applyChanges(wallets, new Map(pendingReversals));
        }
      } else if (op.deletedOnServer && pendingReversals.length > 0) {
        wallets = applyChanges(wallets, new Map(pendingReversals));
      }
      continue;
    }

    if (op.action === 'patch_tx_shares' && Array.isArray(op.updates)) {
      const byTxId = new Map(op.updates.map((u) => [u.txId, u.nextMyShare]));
      transactions = transactions.map((tx) => {
        if (!byTxId.has(tx.id)) return tx;
        pendingTxIds.add(tx.id);
        return { ...tx, my_share: byTxId.get(tx.id), pendingSync: true };
      });
    }
  }

  return {
    wallets,
    categories,
    transactions: sortTransactionsDesc(transactions),
    pendingTxIds,
    pendingWalletIds,
    pendingCategoryIds
  };
}

/**
 * Selects the next eligible outbox operation respecting `notBefore` (Undo delay),
 * backoff `nextAttemptAt`, permanent errors, and per-wallet dependency ordering.
 */
export function pickNextReadyOp(ops, { now = Date.now(), attemptedOpIds = new Set(), blockedWalletIds = new Set(), blockedEntityIds = new Set() } = {}) {
  for (const op of ops) {
    if (!op || attemptedOpIds.has(op.opId) || op.permanentError) continue;
    if (op.notBefore && now < op.notBefore) continue;
    if (op.nextAttemptAt && now < op.nextAttemptAt) continue;
    if (op.inFlightUntil && now < op.inFlightUntil) continue;

    if (op.action === 'insert_tx') {
      const touchesBlockedWallet = walletChanges(op.payload || {}).some(([wid]) => blockedWalletIds.has(wid));
      const parentId = op.payload?.split_parent_id;
      const parentPendingInsert =
        parentId &&
        ops.some(
          (other) =>
            other &&
            other.opId !== op.opId &&
            !other.permanentError &&
            other.action === 'insert_tx' &&
            other.payload?.id === parentId
        );
      const parentBlocked = (parentId && blockedEntityIds.has(parentId)) || parentPendingInsert;
      const categoryBlocked = op.payload?.category_id && blockedEntityIds.has(op.payload.category_id);
      if (touchesBlockedWallet || parentBlocked || categoryBlocked) continue;
    } else if (op.action === 'update_tx') {
      const touchesBlockedWallet = (op.balanceDeltas || []).some(([wid]) => blockedWalletIds.has(wid));
      if (touchesBlockedWallet || blockedEntityIds.has(op.txId)) continue;
    } else if (op.action === 'delete_tx') {
      const touchesBlockedWallet = (op.reversalDeltas || []).some(([wid]) => blockedWalletIds.has(wid));
      if (touchesBlockedWallet || blockedEntityIds.has(op.txId)) continue;
    } else if (op.action === 'patch_tx_shares') {
      if ((op.updates || []).some((u) => blockedEntityIds.has(u.txId))) continue;
    } else if (op.action === 'upsert_wallet' || op.action === 'delete_wallet') {
      if (blockedWalletIds.has(op.walletId) || blockedEntityIds.has(op.walletId)) continue;
    } else if (op.action === 'upsert_category' || op.action === 'delete_category') {
      if (blockedEntityIds.has(op.categoryId)) continue;
    }

    return op;
  }
  return null;
}

export function getSoonestPendingWakeupMs(ops, now = Date.now()) {
  let soonest = Infinity;
  for (const op of ops) {
    if (!op || op.permanentError) continue;
    const target = Math.max(op.notBefore || 0, op.nextAttemptAt || 0, op.inFlightUntil || 0);
    if (target > now && target < soonest) soonest = target;
  }
  return Number.isFinite(soonest) ? Math.max(50, soonest - now) : null;
}

/**
 * Reconciles a cached local workspace snapshot (`localStorage` or IndexedDB)
 * with current outbox ops without double-applying mutations already persisted in that cache.
 */
export function reconcileCachedWorkspace(cachedSnapshot, ops = []) {
  let wallets = Array.isArray(cachedSnapshot?.wallets) ? cachedSnapshot.wallets : [];
  const categories = Array.isArray(cachedSnapshot?.categories) ? cachedSnapshot.categories : [];
  let transactions = Array.isArray(cachedSnapshot?.transactions) ? cachedSnapshot.transactions : [];

  // Normalize any legacy `temp-*` transaction IDs from pre-outbox caches immediately.
  const legacyTempMap = new Map();
  for (const op of ops) {
    if (op.action === 'insert_tx' && op.legacyTempId && op.payload?.id) {
      legacyTempMap.set(op.legacyTempId, op.payload.id);
    }
  }
  if (legacyTempMap.size > 0) {
    transactions = transactions.map((tx) => {
      if (!tx) return tx;
      const mappedId = legacyTempMap.get(tx.id);
      const mappedParent = legacyTempMap.get(tx.split_parent_id);
      if (!mappedId && !mappedParent) return tx;
      return {
        ...tx,
        ...(mappedId ? { id: mappedId } : {}),
        ...(mappedParent ? { split_parent_id: mappedParent } : {})
      };
    });
  }

  const appliedTokens = Array.isArray(cachedSnapshot?.appliedOutboxTokens)
    ? new Set(cachedSnapshot.appliedOutboxTokens)
    : null;

  let unappliedOps;
  if (appliedTokens) {
    const appliedRevByOpId = new Map();
    for (const token of appliedTokens) {
      const sep = String(token).lastIndexOf(':');
      if (sep <= 0) continue;
      const idPart = String(token).slice(0, sep);
      const revPart = Number(String(token).slice(sep + 1));
      if (Number.isFinite(revPart) && revPart > (appliedRevByOpId.get(idPart) || 0)) {
        appliedRevByOpId.set(idPart, revPart);
      }
    }

    unappliedOps = ops
      .filter((op) => !appliedTokens.has(getOutboxOpToken(op)))
      .map((op) => {
        if (op.action === 'update_tx' && op.revDeltas) {
          const prevAppliedRev = appliedRevByOpId.get(op.opId) || 0;
          if (prevAppliedRev <= 0) return op;
          let incrementalDeltas = [];
          for (const [revKey, pairs] of Object.entries(op.revDeltas)) {
            if (Number(revKey) > prevAppliedRev && Array.isArray(pairs)) {
              incrementalDeltas = mergeDeltaPairs(incrementalDeltas, pairs);
            }
          }
          return { ...op, balanceDeltas: incrementalDeltas };
        }
        if (op.action === 'delete_tx') {
          const compactedUpdates = Array.isArray(op.compactedUpdateOps)
            ? op.compactedUpdateOps
            : op.compactedUpdateOp
            ? [op.compactedUpdateOp]
            : [];
          if (compactedUpdates.length === 0) return op;
          let alreadyAppliedDeltas = [];
          for (const uOp of compactedUpdates) {
            if (!uOp?.opId) continue;
            const prevAppliedRev = appliedRevByOpId.get(uOp.opId) || 0;
            if (prevAppliedRev <= 0) continue;
            if (uOp.revDeltas) {
              for (const [revKey, pairs] of Object.entries(uOp.revDeltas)) {
                if (Number(revKey) <= prevAppliedRev && Array.isArray(pairs)) {
                  alreadyAppliedDeltas = mergeDeltaPairs(alreadyAppliedDeltas, pairs);
                }
              }
            } else if (Array.isArray(uOp.balanceDeltas)) {
              alreadyAppliedDeltas = mergeDeltaPairs(alreadyAppliedDeltas, uOp.balanceDeltas);
            }
          }
          if (alreadyAppliedDeltas.length === 0) return op;
          return {
            ...op,
            reversalDeltas: mergeDeltaPairs(
              op.reversalDeltas,
              alreadyAppliedDeltas.map(([wid, d]) => [wid, -d])
            )
          };
        }
        return op;
      });
    const unappliedInsertIds = new Set(
      unappliedOps.filter((op) => op.action === 'insert_tx' && op.payload?.id).map((op) => op.payload.id)
    );
    if (unappliedInsertIds.size > 0) {
      const staleById = new Set();
      for (const tx of transactions) {
        if (tx?.id && unappliedInsertIds.has(tx.id)) {
          staleById.add(tx.id);
          const reversal = new Map(walletChanges(tx).map(([wid, d]) => [wid, -d]));
          wallets = applyChanges(wallets, reversal);
        }
      }
      if (staleById.size > 0) {
        transactions = transactions.filter((tx) => !staleById.has(tx?.id));
      }
    }
  } else {
    const cachedTxIds = new Set(transactions.map((tx) => tx?.id).filter(Boolean));
    unappliedOps = ops.filter(
      (op) =>
        op.action === 'insert_tx' &&
        !cachedTxIds.has(op.payload?.id) &&
        !(op.legacyTempId && cachedTxIds.has(op.legacyTempId))
    );
  }

  const overlaid = applyOutboxOverlay({ wallets, categories, transactions }, unappliedOps);
  const { pendingTxIds, pendingWalletIds, pendingCategoryIds } = getPendingEntitySets(ops);
  return {
    wallets: overlaid.wallets.map((w) =>
      pendingWalletIds.has(w.id) ? { ...w, pendingSync: true } : w.pendingSync ? { ...w, pendingSync: false } : w
    ),
    categories: overlaid.categories.map((c) =>
      pendingCategoryIds.has(c.id) ? { ...c, pendingSync: true } : c.pendingSync ? { ...c, pendingSync: false } : c
    ),
    transactions: overlaid.transactions.map((tx) =>
      pendingTxIds.has(tx.id) ? { ...tx, pendingSync: true } : tx.pendingSync ? { ...tx, pendingSync: false } : tx
    )
  };
}