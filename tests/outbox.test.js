import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  IN_FLIGHT_LEASE_MS,
  applyOutboxOverlay,
  compactOutboxOps,
  computeNextBackoffMs,
  createOutboxOp,
  getOutboxOpToken,
  getSoonestPendingWakeupMs,
  isLockedOp,
  isPermanentSyncError,
  pickNextReadyOp,
  readUserOutbox,
  reconcileCachedWorkspace,
  writeUserOutbox
} from '../src/outbox.js';
import { OFFLINE_QUEUE_KEY, SYNC_OUTBOX_KEY } from '../src/constants.js';
import { resetRpcCapabilityCache, sendOutboxOp } from '../src/ledger.js';

globalThis.crypto ??= webcrypto;

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    }
  };
}

test('compactOutboxOps merges local insert + edit + split patch and cancels insert + delete cleanly', () => {
  const userId = 'u-1';
  const txId = 'tx-local-1';
  const childId = 'tx-child-1';

  const insertOp = createOutboxOp({
    userId,
    action: 'insert_tx',
    entityId: txId,
    payload: { id: txId, user_id: userId, wallet_id: 'w1', type: 'expense', amount: 120, note: 'Lunch' }
  });
  const childOp = createOutboxOp({
    userId,
    action: 'insert_tx',
    entityId: childId,
    payload: { id: childId, user_id: userId, wallet_id: 'w1', type: 'income', amount: 60, split_parent_id: txId }
  });

  // Update of un-synced insert folds directly into insert payload
  const editOp = createOutboxOp({
    userId,
    action: 'update_tx',
    entityId: txId,
    txId,
    walletId: 'w1',
    fields: { amount: 140, note: 'Lunch split' },
    balanceDeltas: [['w1', -20]]
  });
  let ops = compactOutboxOps([insertOp, childOp], editOp);
  assert.equal(ops.length, 2);
  assert.equal(ops[0].payload.amount, 140);
  assert.equal(ops[0].payload.note, 'Lunch split');
  assert.equal(ops[0].rev, 2);

  // Share patch folds into un-synced insert as well
  const shareOp = createOutboxOp({
    userId,
    action: 'patch_tx_shares',
    entityId: `shares-${txId}`,
    updates: [{ txId, nextMyShare: 70 }]
  });
  ops = compactOutboxOps(ops, shareOp);
  assert.equal(ops.length, 2);
  assert.equal(ops[0].payload.my_share, 70);

  // Deleting un-synced insert removes it completely and unlinks queued child settlement
  const delOp = createOutboxOp({
    userId,
    action: 'delete_tx',
    entityId: txId,
    txId,
    walletId: 'w1',
    reversalDeltas: [['w1', 140]]
  });
  ops = compactOutboxOps(ops, delOp);
  assert.equal(ops.length, 1);
  assert.equal(ops[0].payload.id, childId);
  assert.equal(ops[0].payload.split_parent_id, null);
});

test('compactOutboxOps preserves net balance delta and Undo metadata when merging server update + delete', () => {
  const userId = 'u-1';
  const txId = 'tx-srv-1';

  // Server originally had expense 100 on w1. Offline edit 1 -> 150 (delta -50), edit 2 -> 180 (delta -30).
  const edit1 = createOutboxOp({
    userId,
    action: 'update_tx',
    entityId: txId,
    txId,
    fields: { amount: 150 },
    balanceDeltas: [['w1', -50]]
  });
  const edit2 = createOutboxOp({
    userId,
    action: 'update_tx',
    entityId: txId,
    txId,
    fields: { amount: 180 },
    balanceDeltas: [['w1', -30]]
  });
  let ops = compactOutboxOps([edit1], edit2);
  assert.equal(ops.length, 1);
  assert.deepEqual(ops[0].balanceDeltas, [['w1', -80]]);
  assert.equal(ops[0].fields.amount, 180);

  // Deleting the 180 expense passes +180 client reversal; net server reversal must be (-80 + 180 = +100).
  const del = createOutboxOp({
    userId,
    action: 'delete_tx',
    entityId: txId,
    txId,
    reversalDeltas: [['w1', 180]],
    notBefore: Date.now() + 4200
  });
  ops = compactOutboxOps(ops, del);
  assert.equal(ops.length, 1);
  assert.equal(ops[0].action, 'delete_tx');
  assert.deepEqual(ops[0].reversalDeltas, [['w1', 100]]);
  assert.equal(ops[0].compactedUpdateOp?.fields?.amount, 180);
});

test('compactOutboxOps never mutates in-flight activeOpId entries', () => {
  const userId = 'u-1';
  const txId = 'tx-inflight';
  const insertOp = createOutboxOp({
    userId,
    action: 'insert_tx',
    entityId: txId,
    payload: { id: txId, user_id: userId, wallet_id: 'w1', type: 'expense', amount: 50 }
  });
  const updateOp = createOutboxOp({
    userId,
    action: 'update_tx',
    entityId: txId,
    txId,
    fields: { amount: 75 },
    balanceDeltas: [['w1', -25]]
  });

  const ops = compactOutboxOps([insertOp], updateOp, { activeOpId: insertOp.opId });
  assert.equal(ops.length, 2);
  assert.equal(ops[0].payload.amount, 50);
  assert.equal(ops[1].action, 'update_tx');
  assert.equal(ops[1].fields.amount, 75);
});

test('applyOutboxOverlay and reconcileCachedWorkspace protect optimistic state and migrate legacy queue', () => {
  const userId = 'u-1';
  const legacyPayload = {
    id: 'real-uuid-99',
    user_id: userId,
    wallet_id: 'w1',
    type: 'expense',
    amount: 45,
    note: 'Coffee',
    created_at: '2026-04-01T10:00:00.000Z'
  };
  const storage = createMemoryStorage({
    [OFFLINE_QUEUE_KEY]: JSON.stringify([
      { action: 'insert_tx', tempId: 'temp-real-uuid-99', payload: legacyPayload }
    ])
  });

  const migrated = readUserOutbox(userId, storage);
  assert.equal(migrated.length, 1);
  assert.equal(migrated[0].legacyTempId, 'temp-real-uuid-99');
  assert.equal(storage.getItem(OFFLINE_QUEUE_KEY), null);
  assert.ok(storage.getItem(SYNC_OUTBOX_KEY));

  // Simulated hot cache still contains temp-real-uuid-99 and pre-deducted balance = 55
  const cacheWithLegacyTx = {
    wallets: [{ id: 'w1', name: 'Cash', balance: 55 }],
    categories: [],
    transactions: [{ ...legacyPayload, id: 'temp-real-uuid-99', pendingSync: true }],
    appliedOutboxTokens: [getOutboxOpToken(migrated[0])]
  };
  const reconciledCurrent = reconcileCachedWorkspace(cacheWithLegacyTx, migrated);
  // Balance must NOT double deduct and tx remains present once
  assert.equal(reconciledCurrent.wallets[0].balance, 55);
  assert.equal(reconciledCurrent.transactions.length, 1);
  assert.equal(reconciledCurrent.transactions[0].pendingSync, true);

  // If hot cache lacks the outbox token (crash before 220ms persist), reconcileCachedWorkspace applies delta cleanly
  const staleCache = {
    wallets: [{ id: 'w1', name: 'Cash', balance: 100 }],
    categories: [],
    transactions: []
  };
  const reconciledStale = reconcileCachedWorkspace(staleCache, migrated);
  assert.equal(reconciledStale.wallets[0].balance, 55);
  assert.equal(reconciledStale.transactions.length, 1);
  assert.equal(reconciledStale.transactions[0].id, 'real-uuid-99');

  // applyOutboxOverlay also preserves offline wallet create + edit + delete on server pull
  const ops = [
    createOutboxOp({
      userId,
      action: 'upsert_wallet',
      entityId: 'w-new',
      walletId: 'w-new',
      isNew: true,
      fields: { name: 'Travel Card', balance: 500, currency: 'USD', user_id: userId }
    }),
    createOutboxOp({
      userId,
      action: 'update_tx',
      entityId: 'tx-existing',
      txId: 'tx-existing',
      fields: { note: 'Updated offline' },
      balanceDeltas: [['w1', -10]]
    })
  ];
  const overlaid = applyOutboxOverlay(
    {
      wallets: [{ id: 'w1', name: 'Cash', balance: 100 }],
      categories: [],
      transactions: [
        { id: 'tx-existing', wallet_id: 'w1', type: 'expense', amount: 10, note: 'Old', created_at: '2026-04-01T08:00:00Z' }
      ]
    },
    ops
  );
  assert.equal(overlaid.wallets.length, 2);
  assert.equal(overlaid.wallets[0].balance, 90);
  assert.equal(overlaid.wallets[1].name, 'Travel Card');
  assert.equal(overlaid.transactions[0].note, 'Updated offline');

  // Multi-user isolation inside unified outbox key
  writeUserOutbox(
    'u-2',
    [createOutboxOp({ userId: 'u-2', action: 'delete_category', entityId: 'c-2', categoryId: 'c-2' })],
    storage
  );
  assert.equal(readUserOutbox('u-1', storage).length, 1);
  assert.equal(readUserOutbox('u-2', storage).length, 1);
});

test('pickNextReadyOp enforces Undo buffer, backoff, and per-wallet blocking without stalling other wallets', () => {
  const now = 1_000_000;
  const userId = 'u-1';
  const delayedDelete = createOutboxOp({
    userId,
    action: 'delete_tx',
    entityId: 'tx-del',
    txId: 'tx-del',
    notBefore: now + 4000
  });
  const opW1First = createOutboxOp({
    userId,
    action: 'insert_tx',
    entityId: 'tx-w1-a',
    payload: { id: 'tx-w1-a', wallet_id: 'w1', type: 'expense', amount: 10 }
  });
  const opW2Ready = createOutboxOp({
    userId,
    action: 'insert_tx',
    entityId: 'tx-w2-a',
    payload: { id: 'tx-w2-a', wallet_id: 'w2', type: 'expense', amount: 25 }
  });
  const opChildOfW1 = createOutboxOp({
    userId,
    action: 'insert_tx',
    entityId: 'tx-w1-child',
    payload: { id: 'tx-w1-child', wallet_id: 'w2', type: 'income', amount: 5, split_parent_id: 'tx-w1-a' }
  });

  const ops = [delayedDelete, opW1First, opW2Ready, opChildOfW1];

  // Undo buffer delays op 0, so opW1First is picked first
  const firstPick = pickNextReadyOp(ops, { now });
  assert.equal(firstPick?.opId, opW1First.opId);

  // Simulate opW1First failing -> w1 and tx-w1-a get blocked; opW2Ready MUST still run while opChildOfW1 waits
  const secondPick = pickNextReadyOp(ops, {
    now,
    attemptedOpIds: new Set([opW1First.opId]),
    blockedWalletIds: new Set(['w1']),
    blockedEntityIds: new Set(['tx-w1-a'])
  });
  assert.equal(secondPick?.opId, opW2Ready.opId);

  const thirdPick = pickNextReadyOp(ops, {
    now,
    attemptedOpIds: new Set([opW1First.opId, opW2Ready.opId]),
    blockedWalletIds: new Set(['w1']),
    blockedEntityIds: new Set(['tx-w1-a'])
  });
  assert.equal(thirdPick, null);
  assert.equal(getSoonestPendingWakeupMs(ops, now), 4000);
  assert.equal(computeNextBackoffMs(0), 1000);
  assert.equal(computeNextBackoffMs(10), 60_000);
  assert.equal(isPermanentSyncError({ code: '23505' }), true);
  assert.equal(isPermanentSyncError({ code: '40001' }), false);
  assert.equal(isPermanentSyncError({ code: '40P01' }), false);
  assert.equal(isPermanentSyncError({ code: 'PGRST204' }), true);
  assert.equal(isPermanentSyncError({ code: 'PGRST116' }), true);
  assert.equal(isPermanentSyncError({ code: 'PGRST002' }), false);
  assert.equal(isPermanentSyncError({ status: 429 }), false);
});

test('sendOutboxOp prefers single-RTT atomic RPCs when installed and falls back cleanly on missing RPC/columns', async () => {
  const storage = createMemoryStorage();
  globalThis.localStorage = storage;
  resetRpcCapabilityCache();

  // Case 1: RPC available -> executes in 1 RPC call with zero table REST calls
  let tableCalls = 0;
  const rpcCalls = [];
  const rpcDb = {
    async rpc(name, params) {
      rpcCalls.push({ name, params });
      return { data: { ok: true }, error: null };
    },
    from() {
      tableCalls += 1;
      throw new Error('Should not query tables when atomic RPC succeeds');
    }
  };

  await sendOutboxOp(rpcDb, {
    action: 'insert_tx',
    payload: { id: 'tx-rpc-1', user_id: 'u1', wallet_id: 'w1', type: 'expense', amount: 50 }
  });
  await sendOutboxOp(rpcDb, {
    action: 'update_tx',
    txId: 'tx-rpc-1',
    fields: { amount: 60 },
    balanceDeltas: [['w1', -10]]
  });
  await sendOutboxOp(rpcDb, {
    action: 'delete_tx',
    txId: 'tx-rpc-1',
    reversalDeltas: [['w1', 60]]
  });
  await sendOutboxOp(rpcDb, {
    action: 'patch_tx_shares',
    updates: [{ txId: 'tx-rpc-2', nextMyShare: 25 }]
  });
  assert.equal(tableCalls, 0);
  assert.deepEqual(
    rpcCalls.map((c) => c.name),
    [
      'ledger_commit_transaction',
      'ledger_update_transaction',
      'ledger_delete_transaction',
      'ledger_batch_update_my_share'
    ]
  );

  // Case 2: RPC missing (42883) -> falls back to REST and caches negative RPC capability
  resetRpcCapabilityCache();
  let restInsertCalls = 0;
  let balanceUpdatedTo = null;
  let fallbackRpcCount = 0;
  const walletPayloadsSeen = [];
  const fallbackDb = {
    async rpc() {
      fallbackRpcCount += 1;
      return { data: null, error: { code: '42883', message: 'function does not exist' } };
    },
    from(table) {
      if (table === 'wallets') {
        return {
          select: () => ({
            in: (_, ids) => ({ data: ids.map((id) => ({ id, balance: 200 })) })
          }),
          update: (patch) => {
            walletPayloadsSeen.push(patch);
            return {
              eq: () => ({
                eq: () => {
                  balanceUpdatedTo = patch.balance;
                  return {};
                },
                select: () => ({
                  maybeSingle: () => {
                    if (Object.prototype.hasOwnProperty.call(patch, 'currency')) {
                      return { data: null, error: { code: 'PGRST204', message: 'Could not find column currency' } };
                    }
                    return { data: { id: 'w1', ...patch }, error: null };
                  }
                })
              })
            };
          }
        };
      }
      assert.equal(table, 'transactions');
      return {
        upsert: (row) => ({
          select: () => ({
            maybeSingle: () => {
              restInsertCalls += 1;
              return { data: row, error: null };
            }
          })
        })
      };
    }
  };

  await sendOutboxOp(
    fallbackDb,
    {
      action: 'insert_tx',
      payload: { id: 'tx-fb-1', user_id: 'u1', wallet_id: 'w1', type: 'expense', amount: 40 }
    },
    () => {}
  );
  // Second call for ledger_commit_transaction skips db.rpc() because capability was cached false
  await sendOutboxOp(
    fallbackDb,
    {
      action: 'insert_tx',
      payload: { id: 'tx-fb-2', user_id: 'u1', wallet_id: 'w1', type: 'expense', amount: 10 }
    },
    () => {}
  );
  assert.equal(fallbackRpcCount, 1);
  assert.equal(restInsertCalls, 2);
  assert.equal(balanceUpdatedTo, 190);

  // Missing optional column `currency` on upsert_wallet retries without it cleanly
  const walletUpdated = await sendOutboxOp(fallbackDb, {
    action: 'upsert_wallet',
    walletId: 'w1',
    isNew: false,
    fields: { name: 'Bank', currency: 'INR' }
  });
  assert.equal(walletUpdated.name, 'Bank');
  assert.ok(walletPayloadsSeen.some((p) => Object.prototype.hasOwnProperty.call(p, 'currency')));
  assert.ok(walletPayloadsSeen.some((p) => p.name === 'Bank' && !Object.prototype.hasOwnProperty.call(p, 'currency')));
});

test('compactOutboxOps merges consecutive upsert_wallet edits and preserves balance updates on overlay', () => {
  let ops = [];
  ops = compactOutboxOps(
    ops,
    createOutboxOp({
      userId: 'u1',
      action: 'upsert_wallet',
      walletId: 'w1',
      isNew: false,
      fields: { name: 'Cash', balance: 1590, currency: 'INR' }
    })
  );
  ops = compactOutboxOps(
    ops,
    createOutboxOp({
      userId: 'u1',
      action: 'upsert_wallet',
      walletId: 'w1',
      isNew: false,
      fields: { name: 'Cash', color: '#9B7EDE' }
    })
  );
  assert.equal(ops.length, 1);
  assert.equal(ops[0].fields.balance, 1590);
  assert.equal(ops[0].fields.color, '#9B7EDE');

  const overlaid = applyOutboxOverlay(
    {
      wallets: [{ id: 'w1', name: 'Wallet', balance: 2178, currency: 'INR' }],
      categories: [],
      transactions: []
    },
    ops
  );
  assert.equal(overlaid.wallets[0].balance, 1590);
  assert.equal(overlaid.wallets[0].pendingSync, true);

  // Explicit reset to zero balance persists cleanly
  const zeroOps = compactOutboxOps(
    ops,
    createOutboxOp({
      userId: 'u1',
      action: 'upsert_wallet',
      walletId: 'w1',
      isNew: false,
      fields: { name: 'Cash', balance: 0, currency: 'INR' }
    })
  );
  const zeroOverlaid = applyOutboxOverlay(
    {
      wallets: [{ id: 'w1', name: 'Wallet', balance: 1590, currency: 'INR' }],
      categories: [],
      transactions: []
    },
    zeroOps
  );
  assert.equal(zeroOverlaid.wallets[0].balance, 0);
});

test('isLockedOp honors active cross-tab inFlightUntil leases and compactOutboxOps does not mutate leased ops', () => {
  const userId = 'u-lease';
  const txId = 'tx-lease-1';
  const now = 5_000_000;

  const baseOp = createOutboxOp({
    userId,
    action: 'update_tx',
    entityId: txId,
    txId,
    fields: { amount: 120, note: 'Tab A' },
    balanceDeltas: [['w1', -20]]
  });
  const leasedOp = {
    ...baseOp,
    inFlightBy: 'tab-a',
    inFlightUntil: now + IN_FLIGHT_LEASE_MS
  };

  assert.equal(isLockedOp(leasedOp, null, now), true);
  assert.equal(isLockedOp(leasedOp, null, now + IN_FLIGHT_LEASE_MS - 1), true);
  assert.equal(isLockedOp(leasedOp, null, now + IN_FLIGHT_LEASE_MS), false);
  assert.equal(isLockedOp({ ...baseOp, action: 'insert_tx', parentCommitted: true }, null, now), true);

  // Expired leases remain eligible for pickNextReadyOp so a crashed tab never stalls the queue
  assert.equal(pickNextReadyOp([leasedOp], { now: now + IN_FLIGHT_LEASE_MS })?.opId, leasedOp.opId);

  const tabBEdit = createOutboxOp({
    userId,
    action: 'update_tx',
    entityId: txId,
    txId,
    fields: { amount: 150, note: 'Tab B' },
    balanceDeltas: [['w1', -30]]
  });

  // While leased in Tab A, Tab B must append separately rather than mutating/bumping leasedOp
  const opsWhileLeased = compactOutboxOps([leasedOp], tabBEdit, { now });
  assert.equal(opsWhileLeased.length, 2);
  assert.equal(opsWhileLeased[0].rev, 1);
  assert.equal(opsWhileLeased[0].fields.amount, 120);
  assert.equal(opsWhileLeased[1].opId, tabBEdit.opId);

  // Once the lease expires, compaction can merge normally
  const opsAfterExpiry = compactOutboxOps([leasedOp], tabBEdit, { now: now + IN_FLIGHT_LEASE_MS + 1 });
  assert.equal(opsAfterExpiry.length, 1);
  assert.equal(opsAfterExpiry[0].rev, 2);
  assert.equal(opsAfterExpiry[0].fields.amount, 150);
});

test('reconcileCachedWorkspace avoids double-applying compacted update_tx delta when delete_tx is unapplied', () => {
  const userId = 'u-reconcile';
  const txId = 'tx-edit-del';

  // Server had expense 100 on w1 (balance 1000). Edit 100 -> 150 (-50 delta).
  const edit1 = createOutboxOp({
    userId,
    action: 'update_tx',
    entityId: txId,
    txId,
    fields: { amount: 150 },
    balanceDeltas: [['w1', -50]]
  });
  const delOp = createOutboxOp({
    userId,
    action: 'delete_tx',
    entityId: txId,
    txId,
    reversalDeltas: [['w1', 150]]
  });
  const compacted = compactOutboxOps([edit1], delOp);
  assert.equal(compacted.length, 1);
  assert.deepEqual(compacted[0].reversalDeltas, [['w1', 100]]);

  // Case 1: Cache already persisted edit1 (balance 950, appliedOutboxTokens has edit1:1) before delete persisted
  const cacheAfterEdit = {
    wallets: [{ id: 'w1', name: 'Cash', balance: 950 }],
    categories: [],
    transactions: [{ id: txId, wallet_id: 'w1', type: 'expense', amount: 150, created_at: '2026-12-01T10:00:00Z' }],
    appliedOutboxTokens: [getOutboxOpToken(edit1)]
  };
  const reconciledWithAppliedEdit = reconcileCachedWorkspace(cacheAfterEdit, compacted);
  assert.equal(reconciledWithAppliedEdit.wallets[0].balance, 1100);
  assert.equal(reconciledWithAppliedEdit.transactions.length, 0);

  // Case 2: Cache predates edit1 (balance 1000, appliedOutboxTokens empty) -> apply full net server reversal (+100)
  const staleCacheBeforeEdit = {
    wallets: [{ id: 'w1', name: 'Cash', balance: 1000 }],
    categories: [],
    transactions: [{ id: txId, wallet_id: 'w1', type: 'expense', amount: 100, created_at: '2026-12-01T10:00:00Z' }],
    appliedOutboxTokens: []
  };
  const reconciledStale = reconcileCachedWorkspace(staleCacheBeforeEdit, compacted);
  assert.equal(reconciledStale.wallets[0].balance, 1100);
  assert.equal(reconciledStale.transactions.length, 0);

  // Case 3: Multi-revision edit (rev 1 persisted -50 -> 950; rev 2 unpersisted -30 -> 920; delete +180 -> 1100)
  const edit2 = createOutboxOp({
    userId,
    action: 'update_tx',
    entityId: txId,
    txId,
    fields: { amount: 180 },
    balanceDeltas: [['w1', -30]]
  });
  const multiEdit = compactOutboxOps([edit1], edit2);
  const multiCompacted = compactOutboxOps(
    multiEdit,
    createOutboxOp({
      userId,
      action: 'delete_tx',
      entityId: txId,
      txId,
      reversalDeltas: [['w1', 180]]
    })
  );
  const reconciledPartialEdit = reconcileCachedWorkspace(cacheAfterEdit, multiCompacted);
  assert.equal(reconciledPartialEdit.wallets[0].balance, 1100);
  assert.equal(reconciledPartialEdit.transactions.length, 0);
});

test('pickNextReadyOp skips active inFlightUntil leases and getSoonestPendingWakeupMs schedules lease expiry wakeup', () => {
  const now = 8_000_000;
  const leasedOp = {
    ...createOutboxOp({
      userId: 'u-multi',
      action: 'insert_tx',
      entityId: 'tx-a',
      payload: { id: 'tx-a', user_id: 'u-multi', wallet_id: 'w1', type: 'expense', amount: 50 }
    }),
    inFlightBy: 'tab-other',
    inFlightUntil: now + 12_000
  };
  const readyOp = createOutboxOp({
    userId: 'u-multi',
    action: 'insert_tx',
    entityId: 'tx-b',
    payload: { id: 'tx-b', user_id: 'u-multi', wallet_id: 'w2', type: 'expense', amount: 25 }
  });

  // Active lease must be skipped even when no in-tab lock or local activeOpId exists
  assert.equal(pickNextReadyOp([leasedOp], { now }), null);
  assert.equal(pickNextReadyOp([leasedOp, readyOp], { now })?.opId, readyOp.opId);
  assert.equal(getSoonestPendingWakeupMs([leasedOp], now), 12_000);
  assert.equal(pickNextReadyOp([leasedOp], { now: now + 12_000 })?.opId, leasedOp.opId);
});

test('compactOutboxOps clears update_tx to_wallet_id and strips deleted destination wallet from deltas on delete_wallet', () => {
  const userId = 'u-delw';
  const txId = 'tx-tr-1';
  const updateOp = {
    ...createOutboxOp({
      userId,
      action: 'update_tx',
      entityId: txId,
      txId,
      walletId: 'wallet-a',
      fields: {
        amount: 200,
        wallet_id: 'wallet-a',
        to_wallet_id: 'wallet-b',
        to_amount: 2.5
      },
      balanceDeltas: [
        ['wallet-a', -100],
        ['wallet-b', 2.5]
      ]
    }),
    rev: 2,
    revDeltas: {
      1: [
        ['wallet-a', -50],
        ['wallet-b', 1.25]
      ],
      2: [
        ['wallet-a', -50],
        ['wallet-b', 1.25]
      ]
    }
  };
  const deleteWalletOp = createOutboxOp({
    userId,
    action: 'delete_wallet',
    entityId: 'wallet-b',
    walletId: 'wallet-b'
  });

  const compacted = compactOutboxOps([updateOp], deleteWalletOp);
  const adjustedUpdate = compacted.find((op) => op.opId === updateOp.opId);
  assert.ok(adjustedUpdate);
  assert.equal(adjustedUpdate.fields.to_wallet_id, null);
  assert.equal(adjustedUpdate.fields.to_amount, null);
  assert.deepEqual(adjustedUpdate.balanceDeltas, [['wallet-a', -100]]);
  assert.deepEqual(adjustedUpdate.revDeltas[1], [['wallet-a', -50]]);
  assert.deepEqual(adjustedUpdate.revDeltas[2], [['wallet-a', -50]]);
  assert.equal(compacted.some((op) => op.action === 'delete_wallet' && op.walletId === 'wallet-b'), true);
});
