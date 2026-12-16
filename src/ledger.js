import { getTransferReceiveAmount, roundMoney } from './analytics.js';

const MAX_CAS_RETRIES = 4;

function roundLedgerMoney(value) {
  return roundMoney(value, 3);
}

function isAtomicRpcEnabled(options) {
  if (typeof options?.atomicRpc === 'boolean') return options.atomicRpc;
  try {
    return import.meta.env?.VITE_ATOMIC_LEDGER_RPC === 'true';
  } catch {
    return false;
  }
}

const rpcCapabilityCache = new Map();

export function isMissingRpcError(error) {
  if (!error) return false;
  const code = String(error.code || '').trim();
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42883' ||
    code === 'PGRST202' ||
    msg.includes('could not find the function') ||
    (msg.includes('function') && msg.includes('does not exist'))
  );
}

export function isMissingColumnError(error) {
  if (!error) return false;
  const code = String(error.code || '').trim();
  const msg = String(error.message || '').toLowerCase();
  return code === '42703' || code === 'PGRST204' || (msg.includes('column') && msg.includes('does not exist'));
}

export function getCachedRpcCapability(rpcName) {
  return rpcCapabilityCache.get(rpcName);
}

export function setCachedRpcCapability(rpcName, supported) {
  rpcCapabilityCache.set(rpcName, Boolean(supported));
}

export function resetRpcCapabilityCache() {
  rpcCapabilityCache.clear();
}

export function newEntryId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function walletChanges(transaction) {
  const amount = Number(transaction.amount) || 0;
  const byAccount = new Map();

  if (transaction.wallet_id) {
    const firstDelta = transaction.type === 'income' ? amount : -amount;
    byAccount.set(transaction.wallet_id, roundLedgerMoney(firstDelta));
  }
  if (transaction.type === 'transfer' && transaction.to_wallet_id) {
    const receiveAmount = getTransferReceiveAmount(transaction);
    const prev = byAccount.get(transaction.to_wallet_id) || 0;
    const next = roundLedgerMoney(prev + receiveAmount);
    if (next === 0) byAccount.delete(transaction.to_wallet_id);
    else byAccount.set(transaction.to_wallet_id, next);
  }

  return [...byAccount.entries()];
}

export function applyChanges(wallets, deltas) {
  return wallets.map((wallet) => {
    const delta = deltas.get(wallet.id);
    return delta ? { ...wallet, balance: roundLedgerMoney(Number(wallet.balance) + delta) } : wallet;
  });
}

export function sortTransactionsDesc(transactions) {
  const tsCache = new Map();
  const getTs = (tx) => {
    let ts = tsCache.get(tx);
    if (ts === undefined) {
      ts = tx?.created_at ? Date.parse(tx.created_at) || 0 : 0;
      tsCache.set(tx, ts);
    }
    return ts;
  };
  return [...transactions].sort((a, b) => getTs(b) - getTs(a));
}

export function insertTransactionSorted(transactions, entry) {
  const entryTs = entry?.created_at ? Date.parse(entry.created_at) || 0 : 0;
  if (!transactions.length) return [entry];
  const firstTs = transactions[0]?.created_at ? Date.parse(transactions[0].created_at) || 0 : 0;
  if (entryTs >= firstTs) return [entry, ...transactions];

  const next = transactions.slice();
  let insertAt = next.length;
  for (let i = 1; i < next.length; i++) {
    const rowTs = next[i]?.created_at ? Date.parse(next[i].created_at) || 0 : 0;
    if (entryTs >= rowTs) {
      insertAt = i;
      break;
    }
  }
  next.splice(insertAt, 0, entry);
  return next;
}

export function withPendingEntries(wallets, transactions, queue) {
  const persistedIds = new Set(transactions.map((transaction) => transaction.id));
  const pendingItems = queue.filter((item) => !persistedIds.has(item.payload.id));
  const pendingDeltas = new Map();

  for (const { payload } of pendingItems) {
    for (const [accountId, delta] of walletChanges(payload)) {
      pendingDeltas.set(accountId, roundLedgerMoney((pendingDeltas.get(accountId) || 0) + delta));
    }
  }

  return {
    wallets: applyChanges(wallets, pendingDeltas),
    transactions: sortTransactionsDesc([
      ...transactions,
      ...pendingItems.map(({ tempId, payload }) => ({ ...payload, id: tempId, pendingSync: true }))
    ])
  };
}

async function readBalances(db, deltas) {
  const accountIds = [...deltas].map(([accountId]) => accountId);
  if (!accountIds.length) return {};

  const { data, error } = await db.from('wallets').select('id,balance').in('id', accountIds);
  if (error) throw error;
  if (data.length !== accountIds.length) {
    throw new Error('An account referenced by this transaction is no longer available.');
  }
  return Object.fromEntries(data.map((account) => [account.id, account.balance]));
}

async function executeBalanceCas(db, accountId, previousBalance, targetBalance) {
  const baseQuery = db.from('wallets').update({ balance: targetBalance }).eq('id', accountId);
  const filteredQuery = previousBalance == null
    ? baseQuery.is('balance', null)
    : baseQuery.eq('balance', previousBalance);
  return typeof filteredQuery?.select === 'function' ? filteredQuery.select('id') : filteredQuery;
}

async function commitBalanceUpdates(
  db,
  balancesBefore,
  deltas,
  onAccountApplied,
  { allowTriggerNoop = false, atomicRpc = false } = {}
) {
  for (const [accountId, delta] of deltas) {
    if (atomicRpc && typeof db.rpc === 'function') {
      const { error } = await db.rpc('ledger_adjust_wallet_balance', {
        p_wallet_id: accountId,
        p_delta: roundLedgerMoney(delta)
      });
      if (error) throw error;
      onAccountApplied?.(accountId);
      continue;
    }

    let previousBalance = balancesBefore[accountId];
    let applied = false;

    for (let attempt = 0; attempt <= MAX_CAS_RETRIES; attempt++) {
      const targetBalance = roundLedgerMoney(Number(previousBalance) + delta);
      const result = await executeBalanceCas(db, accountId, previousBalance, targetBalance);
      if (result.error) throw result.error;

      // Real PostgREST returns data rows when .select('id') is supported; mock DBs omit data.
      if (!Array.isArray(result.data) || result.data.length > 0) {
        applied = true;
        break;
      }

      // Zero rows matched previousBalance on attempt 0: verify whether a synchronous DB trigger already updated balance.
      // Narrowed strictly to attempt === 0 and non-atomicRpc mode so retries (attempt > 0) or atomic RPC paths
      // never misclassify concurrent equal-delta writes from other devices as trigger no-ops.
      const freshBalances = await readBalances(db, [[accountId, delta]]);
      const currentBalance = freshBalances[accountId];
      if (allowTriggerNoop && !atomicRpc && attempt === 0 && roundLedgerMoney(currentBalance) === targetBalance) {
        applied = true;
        break;
      }
      previousBalance = currentBalance;
    }

    if (!applied) {
      throw new Error('Concurrent balance modification detected. Please sync and retry.');
    }
    onAccountApplied?.(accountId);
  }
}

export async function writeTransactionChange(db, changes, executeMutation, options = {}) {
  const atomicRpc = isAtomicRpcEnabled(options);
  const nonZeroDeltas = [...changes].filter(([, delta]) => roundLedgerMoney(delta) !== 0);
  const balancesBefore = atomicRpc ? {} : await readBalances(db, nonZeroDeltas);
  const { error } = await executeMutation().select('id').single();
  if (error) throw error;

  try {
    await commitBalanceUpdates(db, balancesBefore, nonZeroDeltas, null, {
      allowTriggerNoop: true,
      atomicRpc
    });
    return options.returnResult ? { ok: true, error: null } : true;
  } catch (error) {
    console.error('[ledger] Balance update failed after transaction mutation:', error);
    if (typeof options.onBalanceError === 'function') {
      options.onBalanceError(error);
    }
    return options.returnResult ? { ok: false, error } : false;
  }
}

// Supports schemas both with and without an insert balance trigger by persisting
// pre-insert balances alongside the queued UUID so retries finish pending transfer legs safely.
export async function sendQueuedEntry(db, entry, checkpoint, options = {}) {
  const atomicRpc = isAtomicRpcEnabled(options);
  const payload = { ...entry.payload, id: entry.payload.id || newEntryId() };
  const deltas = walletChanges(payload).filter(([, delta]) => roundLedgerMoney(delta) !== 0);
  let balancesBefore = entry.balancesBefore;

  if (!balancesBefore && !atomicRpc) {
    balancesBefore = await readBalances(db, deltas);
    checkpoint({ ...entry, payload, balancesBefore });
  }

  const { data: insertedRow, error } = await db
    .from('transactions')
    .upsert(payload, { onConflict: 'id', ignoreDuplicates: true })
    .select()
    .maybeSingle();

  if (error) {
    // Clear pre-insert balance snapshots only on explicit SQLSTATE rejections; preserve on transient transport loss.
    if (/^[0-9A-Z]{5}$/.test(error.code || '')) {
      checkpoint({ ...entry, payload, balancesBefore: null });
    }
    throw error;
  }

  let persistedRow = insertedRow;
  if (!persistedRow) {
    const existing = await db.from('transactions').select('*').eq('id', payload.id).single();
    if (existing.error) throw existing.error;
    persistedRow = existing.data;
  }

  let appliedAccounts = entry.appliedWallets || [];
  const remainingDeltas = deltas.filter(([accountId]) => !appliedAccounts.includes(accountId));
  await commitBalanceUpdates(
    db,
    balancesBefore,
    remainingDeltas,
    (accountId) => {
      appliedAccounts = [...appliedAccounts, accountId];
      checkpoint({ ...entry, payload, balancesBefore, appliedWallets: appliedAccounts });
    },
    { allowTriggerNoop: true, atomicRpc }
  );

  return persistedRow;
}

async function tryAtomicRpc(db, rpcName, params) {
  if (typeof db?.rpc !== 'function') return { supported: false, data: null };
  if (getCachedRpcCapability(rpcName) === false) return { supported: false, data: null };

  const { data, error } = await db.rpc(rpcName, params);
  if (!error) {
    setCachedRpcCapability(rpcName, true);
    return { supported: true, data };
  }
  if (isMissingRpcError(error)) {
    setCachedRpcCapability(rpcName, false);
    return { supported: false, data: null };
  }
  throw error;
}

async function resolveAtomicBalanceAdjustFlag(options) {
  if (typeof options?.atomicRpc === 'boolean') return options.atomicRpc;
  if (isAtomicRpcEnabled(options)) return true;
  return getCachedRpcCapability('ledger_adjust_wallet_balance') === true;
}

async function executeWithOptionalColumnFallback(runQuery, fields, optionalColumns = []) {
  const first = await runQuery(fields);
  if (!first?.error || !isMissingColumnError(first.error)) return first;
  const stripped = { ...fields };
  let removedAny = false;
  for (const col of optionalColumns) {
    if (Object.prototype.hasOwnProperty.call(stripped, col)) {
      delete stripped[col];
      removedAny = true;
    }
  }
  if (!removedAny) return first;
  return runQuery(stripped);
}

async function relinkSettlementsOnServer(db, parentId, userId, relinkIds) {
  if (!parentId || !Array.isArray(relinkIds) || relinkIds.length === 0) return;
  const ids = [...new Set(relinkIds.filter((id) => typeof id === 'string' && id.trim().length > 0))];
  if (ids.length === 0) return;
  let query = db.from('transactions').update({ split_parent_id: parentId }).in('id', ids);
  if (userId) query = query.eq('user_id', userId);
  const { error } = await query;
  if (error && !isMissingColumnError(error)) throw error;
}

/**
 * Executes a single unified outbox operation against Supabase.
 * Automatically prefers single-round-trip atomic SQL RPCs when installed
 * and falls back seamlessly to trigger-safe REST + CAS writes otherwise.
 */
export async function sendOutboxOp(db, op, checkpoint = () => {}, options = {}) {
  const atomicBalanceAdjust = await resolveAtomicBalanceAdjustFlag(options);

  if (op.action === 'insert_tx') {
    const payload = { ...op.payload, id: op.payload?.id || newEntryId() };
    const relinkIds = Array.isArray(op.relinkSettlementIds) ? op.relinkSettlementIds : [];
    const ownerUserId = payload.user_id || op.userId;

    if (op.parentCommitted) {
      const committed = op.committedRow || payload;
      if (relinkIds.length > 0) {
        await relinkSettlementsOnServer(db, committed?.id || payload.id, ownerUserId, relinkIds);
      }
      return committed;
    }

    let persistedRow = null;
    let didCommit = false;
    const hasStartedFallback = Boolean(op.balancesBefore || (op.appliedWallets && op.appliedWallets.length > 0));
    if (!hasStartedFallback) {
      try {
        const rpcRes = await tryAtomicRpc(db, 'ledger_commit_transaction', { p_tx: payload });
        if (rpcRes.supported) {
          persistedRow = rpcRes.data;
          didCommit = true;
        }
      } catch (err) {
        if (isMissingColumnError(err) && Object.prototype.hasOwnProperty.call(payload, 'to_amount')) {
          const { to_amount: _omit, ...trimmed } = payload;
          try {
            const retryRes = await tryAtomicRpc(db, 'ledger_commit_transaction', { p_tx: trimmed });
            if (retryRes.supported) {
              persistedRow = retryRes.data;
              didCommit = true;
            }
          } catch (retryErr) {
            if (!isMissingColumnError(retryErr)) throw retryErr;
          }
        } else {
          throw err;
        }
      }
    }

    if (!didCommit) {
      try {
        persistedRow = await sendQueuedEntry(db, { ...op, payload }, checkpoint, { atomicRpc: atomicBalanceAdjust });
      } catch (err) {
        if (isMissingColumnError(err) && Object.prototype.hasOwnProperty.call(payload, 'to_amount')) {
          const { to_amount: _omit, ...trimmed } = payload;
          persistedRow = await sendQueuedEntry(db, { ...op, payload: trimmed }, checkpoint, {
            atomicRpc: atomicBalanceAdjust
          });
        } else {
          throw err;
        }
      }
    }

    if (relinkIds.length > 0) {
      checkpoint({ ...op, payload, parentCommitted: true, committedRow: persistedRow });
      await relinkSettlementsOnServer(db, persistedRow?.id || payload.id, ownerUserId, relinkIds);
    }

    return persistedRow;
  }

  if (op.action === 'update_tx') {
    const fields = { ...(op.fields || {}) };
    const hasStartedFallback = Boolean(
      op.updatedOnServer || op.balancesBefore || (op.appliedWallets && op.appliedWallets.length > 0)
    );
    if (!hasStartedFallback) {
      try {
        const rpcRes = await tryAtomicRpc(db, 'ledger_update_transaction', {
          p_id: op.txId,
          p_fields: fields
        });
        if (rpcRes.supported) return rpcRes.data;
      } catch (err) {
        if (isMissingColumnError(err) && Object.prototype.hasOwnProperty.call(fields, 'to_amount')) {
          delete fields.to_amount;
          try {
            const retryRes = await tryAtomicRpc(db, 'ledger_update_transaction', {
              p_id: op.txId,
              p_fields: fields
            });
            if (retryRes.supported) return retryRes.data;
          } catch (retryErr) {
            if (!isMissingColumnError(retryErr)) throw retryErr;
          }
        } else {
          throw err;
        }
      }
    }

    const nonZeroDeltas = (op.balanceDeltas || []).filter(([, d]) => roundLedgerMoney(d) !== 0);
    let balancesBefore = op.balancesBefore;
    if (!balancesBefore && !atomicBalanceAdjust && !op.updatedOnServer) {
      balancesBefore = await readBalances(db, nonZeroDeltas);
      checkpoint({ ...op, balancesBefore });
    }

    let updatedRow = op.updatedRow || null;
    if (!op.updatedOnServer) {
      const updateRes = await executeWithOptionalColumnFallback(
        (patch) => db.from('transactions').update(patch).eq('id', op.txId).select().maybeSingle(),
        fields,
        ['to_amount']
      );
      if (updateRes.error) {
        if (/^[0-9A-Z]{5}$/.test(updateRes.error.code || '')) {
          checkpoint({ ...op, balancesBefore: null });
        }
        throw updateRes.error;
      }
      if (!updateRes.data) return null;
      updatedRow = updateRes.data;
      checkpoint({ ...op, balancesBefore, updatedOnServer: true, updatedRow });
    }

    let appliedAccounts = op.appliedWallets || [];
    const remainingDeltas = nonZeroDeltas.filter(([accountId]) => !appliedAccounts.includes(accountId));
    await commitBalanceUpdates(
      db,
      balancesBefore || {},
      remainingDeltas,
      (accountId) => {
        appliedAccounts = [...appliedAccounts, accountId];
        checkpoint({ ...op, balancesBefore, updatedOnServer: true, updatedRow, appliedWallets: appliedAccounts });
      },
      { allowTriggerNoop: true, atomicRpc: atomicBalanceAdjust }
    );
    return updatedRow;
  }

  if (op.action === 'delete_tx') {
    const hasStartedFallback = Boolean(
      op.deletedOnServer || op.balancesBefore || (op.appliedWallets && op.appliedWallets.length > 0)
    );
    if (!hasStartedFallback) {
      const rpcRes = await tryAtomicRpc(db, 'ledger_delete_transaction', { p_id: op.txId });
      if (rpcRes.supported) return rpcRes.data;
    }

    const nonZeroDeltas = (op.reversalDeltas || []).filter(([, d]) => roundLedgerMoney(d) !== 0);
    let balancesBefore = op.balancesBefore;
    if (!balancesBefore && !atomicBalanceAdjust && !op.deletedOnServer) {
      balancesBefore = await readBalances(db, nonZeroDeltas);
      checkpoint({ ...op, balancesBefore });
    }

    if (!op.deletedOnServer) {
      const { data, error } = await db.from('transactions').delete().eq('id', op.txId).select('id').maybeSingle();
      if (error) {
        if (/^[0-9A-Z]{5}$/.test(error.code || '')) {
          checkpoint({ ...op, balancesBefore: null });
        }
        throw error;
      }
      if (!data) return { deleted: false, alreadyDeleted: true };
      checkpoint({ ...op, balancesBefore, deletedOnServer: true });
    }

    let appliedAccounts = op.appliedWallets || [];
    const remainingDeltas = nonZeroDeltas.filter(([accountId]) => !appliedAccounts.includes(accountId));
    await commitBalanceUpdates(
      db,
      balancesBefore || {},
      remainingDeltas,
      (accountId) => {
        appliedAccounts = [...appliedAccounts, accountId];
        checkpoint({ ...op, balancesBefore, deletedOnServer: true, appliedWallets: appliedAccounts });
      },
      { allowTriggerNoop: true, atomicRpc: atomicBalanceAdjust }
    );
    return { deleted: true };
  }

  if (op.action === 'patch_tx_shares') {
    const updates = Array.isArray(op.updates) ? op.updates.filter((u) => u?.txId) : [];
    if (updates.length === 0) return [];

    const rpcRes = await tryAtomicRpc(db, 'ledger_batch_update_my_share', {
      p_updates: updates.map((u) => ({ id: u.txId, my_share: u.nextMyShare }))
    });
    if (rpcRes.supported) return rpcRes.data;

    for (let i = 0; i < updates.length; i += 4) {
      const chunk = updates.slice(i, i + 4);
      const results = await Promise.all(
        chunk.map((u) => db.from('transactions').update({ my_share: u.nextMyShare }).eq('id', u.txId))
      );
      const failed = results.find((r) => r?.error);
      if (failed?.error) throw failed.error;
    }
    return updates;
  }

  if (op.action === 'upsert_wallet') {
    const fields = { ...(op.fields || {}) };
    if (op.isNew) {
      const upsertRes = await executeWithOptionalColumnFallback(
        (payload) =>
          db
            .from('wallets')
            .upsert({ ...payload, id: op.walletId }, { onConflict: 'id', ignoreDuplicates: true })
            .select()
            .maybeSingle(),
        fields,
        ['currency']
      );
      if (upsertRes.error) throw upsertRes.error;
      if (upsertRes.data) return upsertRes.data;
      const existing = await db.from('wallets').select('*').eq('id', op.walletId).maybeSingle();
      if (existing.error) throw existing.error;
      return existing.data || { id: op.walletId, ...fields };
    }

    const updateRes = await executeWithOptionalColumnFallback(
      (patch) => db.from('wallets').update(patch).eq('id', op.walletId).select().maybeSingle(),
      fields,
      ['currency']
    );
    if (updateRes.error) throw updateRes.error;
    return updateRes.data;
  }

  if (op.action === 'delete_wallet') {
    const { error } = await db.from('wallets').delete().eq('id', op.walletId);
    if (error) throw error;
    return { deleted: true };
  }

  if (op.action === 'upsert_category') {
    const fields = { ...(op.fields || {}) };
    if (op.isNew) {
      const { data, error } = await db
        .from('categories')
        .upsert({ ...fields, id: op.categoryId }, { onConflict: 'id', ignoreDuplicates: true })
        .select()
        .maybeSingle();
      if (error) throw error;
      if (data) return data;
      const existing = await db.from('categories').select('*').eq('id', op.categoryId).maybeSingle();
      if (existing.error) throw existing.error;
      return existing.data || { id: op.categoryId, ...fields };
    }

    const { data, error } = await db.from('categories').update(fields).eq('id', op.categoryId).select().maybeSingle();
    if (error) throw error;
    return data;
  }

  if (op.action === 'delete_category') {
    const { error } = await db.from('categories').delete().eq('id', op.categoryId);
    if (error) throw error;
    return { deleted: true };
  }

  if (op.action === 'sync_theme_prefs') {
    if (typeof options.syncThemePrefs === 'function') {
      return options.syncThemePrefs(op.snapshot);
    }
    return true;
  }

  if (op.action === 'sync_currency_prefs') {
    if (typeof options.syncCurrencyPrefs === 'function') {
      return options.syncCurrencyPrefs(op.snapshot);
    }
    return true;
  }

  throw new Error(`Unsupported outbox action: ${op.action}`);
}