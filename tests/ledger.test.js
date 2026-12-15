import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { sendQueuedEntry, walletChanges, withPendingEntries, writeTransactionChange } from '../src/ledger.js';

globalThis.crypto ??= webcrypto;

// Simulated PostgREST transport preserving server rows across transient reply failures.
function createMockDatabase({ trigger = false, loseInsertReply = false, failDestination = false } = {}) {
  const balances = new Map([['cash', 100], ['bank', 20]]);
  const transactions = new Map();
  const db = {
    from(table) {
      if (table === 'wallets') {
        return {
          select: () => ({
            in: (_, ids) => ({
              data: ids.filter((id) => balances.has(id)).map((id) => ({ id, balance: balances.get(id) }))
            })
          }),
          update: ({ balance }) => ({
            eq: (_, id) => ({
              eq: (_, previous) => {
                if (id === 'bank' && failDestination) {
                  failDestination = false;
                  return { error: new Error('Connection lost') };
                }
                if (balances.get(id) === previous) balances.set(id, balance);
                return {};
              }
            })
          })
        };
      }

      assert.equal(table, 'transactions');
      return {
        upsert: (row, options) => ({
          select: () => ({
            maybeSingle: () => {
              assert.deepEqual(options, { onConflict: 'id', ignoreDuplicates: true });
              if (transactions.has(row.id)) return { data: null };
              transactions.set(row.id, row);
              if (trigger) {
                balances.set('cash', balances.get('cash') - row.amount);
                balances.set('bank', balances.get('bank') + row.amount);
              }
              if (loseInsertReply) {
                loseInsertReply = false;
                return { error: new Error('Connection lost') };
              }
              return { data: row };
            }
          })
        }),
        select: () => ({ eq: (_, id) => ({ single: () => ({ data: transactions.get(id) }) }) })
      };
    }
  };
  return { db, balances, transactions };
}

const samplePayload = {
  id: 'entry-id',
  user_id: 'owner',
  type: 'transfer',
  amount: 12.5,
  wallet_id: 'cash',
  to_wallet_id: 'bank',
  created_at: '2026-11-01T10:00:00Z'
};
const sampleDraft = { action: 'insert_tx', tempId: 'temp-local', payload: samplePayload };

for (const trigger of [false, true]) {
  test(`retries cleanly after lost insert acknowledgment (trigger=${trigger})`, async () => {
    const { db, balances, transactions } = createMockDatabase({ trigger, loseInsertReply: true });
    let stored = sampleDraft;
    const checkpoint = (next) => { stored = next; };

    await assert.rejects(sendQueuedEntry(db, stored, checkpoint), /Connection lost/);
    const confirmed = await sendQueuedEntry(db, stored, checkpoint);
    assert.equal(confirmed.id, samplePayload.id);
    assert.equal(transactions.size, 1);
    assert.deepEqual([...balances.values()], [87.5, 32.5]);
  });
}

test('completes interrupted transfer without reapplying the completed source leg', async () => {
  const { db, balances, transactions } = createMockDatabase({ failDestination: true });
  let stored = sampleDraft;
  const checkpoint = (next) => { stored = next; };

  await assert.rejects(sendQueuedEntry(db, stored, checkpoint), /Connection lost/);
  assert.deepEqual([...balances.values()], [87.5, 20]);

  // Simulate an external source-account reconciliation prior to reconnect.
  balances.set('cash', 100);
  await sendQueuedEntry(db, stored, checkpoint);
  assert.equal(transactions.size, 1);
  assert.deepEqual([...balances.values()], [100, 32.5]);
});

test('assigns a durable UUID to legacy queued entries prior to initial transmission', async () => {
  const { db, transactions } = createMockDatabase();
  const { id: _id, ...legacyPayload } = samplePayload;
  let assignedId;
  const row = await sendQueuedEntry(db, { ...sampleDraft, payload: legacyPayload }, (next) => {
    if (!assignedId) assert.equal(transactions.size, 0);
    assignedId = next.payload.id;
  });
  assert.ok(assignedId);
  assert.equal(row.id, assignedId);
});

test('overlays only pending entries absent from the server snapshot', () => {
  const wallets = [{ id: 'cash', balance: 100 }, { id: 'bank', balance: 20 }];
  const withPending = withPendingEntries(wallets, [], [sampleDraft]);
  assert.equal(withPending.transactions[0].id, sampleDraft.tempId);
  assert.deepEqual(withPending.wallets.map((w) => w.balance), [87.5, 32.5]);

  const reconciled = withPendingEntries(withPending.wallets, [samplePayload], [sampleDraft]);
  assert.deepEqual(reconciled.transactions, [samplePayload]);
  assert.deepEqual(reconciled.wallets, withPending.wallets);
});

test('preserves account balances when a transaction mutation fails', async () => {
  const { db, balances } = createMockDatabase();
  const failingMutation = () => ({ select: () => ({ single: () => ({ error: new Error('Save failed') }) }) });
  await assert.rejects(writeTransactionChange(db, new Map([['cash', -15]]), failingMutation), /Save failed/);
  assert.equal(balances.get('cash'), 100);
});

test('walletChanges credits cross-currency transfer destination using to_amount or [recv:] note tag', () => {
  assert.deepEqual(
    walletChanges({
      type: 'transfer',
      wallet_id: 'w-usd',
      to_wallet_id: 'w-inr',
      amount: 100,
      note: 'FX transfer [recv:8450]'
    }),
    [
      ['w-usd', -100],
      ['w-inr', 8450]
    ]
  );

  assert.deepEqual(
    walletChanges({
      type: 'transfer',
      wallet_id: 'w-usd',
      to_wallet_id: 'w-inr',
      amount: 100,
      to_amount: 8620,
      note: 'FX transfer [recv:8450]'
    }),
    [
      ['w-usd', -100],
      ['w-inr', 8620]
    ]
  );
});

test('writeTransactionChange does not double-apply balance reversals when DB triggers handle DELETE or UPDATE', async () => {
  // Simulate a Supabase schema with AFTER INSERT/UPDATE/DELETE triggers on transactions
  const balances = new Map([['cash', 1000], ['bank', 500]]);
  const txs = new Map();

  const applyTxEffect = (tx, sign) => {
    for (const [walletId, delta] of walletChanges(tx)) {
      balances.set(walletId, Math.round((balances.get(walletId) + sign * delta) * 1000) / 1000);
    }
  };

  const triggerDb = {
    from(table) {
      if (table === 'wallets') {
        return {
          select: () => ({
            in: async (_, ids) => ({
              data: ids.filter((id) => balances.has(id)).map((id) => ({ id, balance: balances.get(id) })),
              error: null
            })
          }),
          update: ({ balance: nextBal }) => ({
            eq: (_, id) => ({
              eq: (_, prevBal) => ({
                select: async () => {
                  if (balances.get(id) === prevBal) {
                    balances.set(id, nextBal);
                    return { data: [{ id }], error: null };
                  }
                  return { data: [], error: null };
                }
              })
            })
          })
        };
      }
      assert.equal(table, 'transactions');
      return {
        upsert: (row) => ({
          select: () => ({
            maybeSingle: async () => {
              if (txs.has(row.id)) return { data: null, error: null };
              txs.set(row.id, row);
              applyTxEffect(row, 1);
              return { data: row, error: null };
            }
          })
        }),
        update: (fields) => ({
          eq: (_, id) => ({
            select: () => ({
              single: async () => {
                const oldTx = txs.get(id);
                const nextTx = { ...oldTx, ...fields };
                applyTxEffect(oldTx, -1);
                applyTxEffect(nextTx, 1);
                txs.set(id, nextTx);
                return { data: nextTx, error: null };
              }
            })
          })
        }),
        delete: () => ({
          eq: (_, id) => ({
            select: () => ({
              single: async () => {
                const oldTx = txs.get(id);
                applyTxEffect(oldTx, -1);
                txs.delete(id);
                return { data: { id }, error: null };
              }
            })
          })
        })
      };
    }
  };

  // 1. Create an expense (-125) and a transfer (-200 cash, +200 bank)
  const exp = { id: 'tx-exp', user_id: 'u1', type: 'expense', wallet_id: 'cash', amount: 125, created_at: '2026-12-08T00:00:00Z' };
  const xfer = { id: 'tx-xfer', user_id: 'u1', type: 'transfer', wallet_id: 'cash', to_wallet_id: 'bank', amount: 200, created_at: '2026-12-08T00:01:00Z' };
  await sendQueuedEntry(triggerDb, { tempId: 't1', payload: exp }, () => {});
  await sendQueuedEntry(triggerDb, { tempId: 't2', payload: xfer }, () => {});
  assert.equal(balances.get('cash'), 675);
  assert.equal(balances.get('bank'), 700);

  // 2. Edit the expense from 125 -> 175 (delta -50)
  const editDeltas = new Map([['cash', -50]]);
  const editOk = await writeTransactionChange(triggerDb, editDeltas, () =>
    triggerDb.from('transactions').update({ amount: 175 }).eq('id', 'tx-exp')
  );
  assert.equal(editOk, true);
  assert.equal(balances.get('cash'), 625);

  // 3. Delete both transactions -> balances must return EXACTLY to original (1000, 500)
  const delExpOk = await writeTransactionChange(triggerDb, new Map([['cash', 175]]), () =>
    triggerDb.from('transactions').delete().eq('id', 'tx-exp')
  );
  const delXferOk = await writeTransactionChange(
    triggerDb,
    new Map([['cash', 200], ['bank', -200]]),
    () => triggerDb.from('transactions').delete().eq('id', 'tx-xfer')
  );
  assert.equal(delExpOk, true);
  assert.equal(delXferOk, true);
  assert.equal(balances.get('cash'), 1000);
  assert.equal(balances.get('bank'), 500);
});

test('writeTransactionChange logs and reports balance errors instead of silently swallowing them', async () => {
  const { db } = createMockDatabase();
  const failingBalanceDb = {
    from(table) {
      if (table === 'wallets') {
        return {
          select: () => ({ in: async () => ({ data: [{ id: 'cash', balance: 100 }], error: null }) }),
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: async () => ({ data: null, error: new Error('Wallet lock timeout') })
              })
            })
          })
        };
      }
      return db.from(table);
    }
  };

  const loggedErrors = [];
  const origConsoleError = console.error;
  console.error = (...args) => loggedErrors.push(args.join(' '));
  let capturedCallbackErr = null;
  try {
    const res = await writeTransactionChange(
      failingBalanceDb,
      new Map([['cash', -25]]),
      () => ({ select: () => ({ single: async () => ({ data: { id: 'tx-ok' }, error: null }) }) }),
      { returnResult: true, onBalanceError: (err) => { capturedCallbackErr = err; } }
    );
    assert.equal(res.ok, false);
    assert.match(res.error.message, /Wallet lock timeout/);
    assert.match(capturedCallbackErr.message, /Wallet lock timeout/);
    assert.ok(loggedErrors.some((msg) => msg.includes('Wallet lock timeout')));
  } finally {
    console.error = origConsoleError;
  }
});

test('commitBalanceUpdates does not misclassify concurrent equal-delta writes on CAS retries as trigger no-ops', async () => {
  let balance = 100;
  let walletReads = 0;
  let updateCalls = 0;

  const mockDb = {
    from(table) {
      if (table === 'wallets') {
        return {
          select: () => ({
            in: async () => {
              walletReads += 1;
              return { data: [{ id: 'cash', balance }], error: null };
            }
          }),
          update: ({ balance: nextBal }) => ({
            eq: () => ({
              eq: (_, expectedPrev) => ({
                select: async () => {
                  updateCalls += 1;
                  // Attempt 0: another writer changed balance from 100 -> 120 (not equal to target 90)
                  if (updateCalls === 1) {
                    balance = 120;
                    return { data: [], error: null };
                  }
                  // Attempt 1 (retry): another writer concurrently applied -10 (120 -> 110) which equals our targetBalance (110)!
                  // Because attempt > 0, allowTriggerNoop MUST NOT treat 110 as a trigger no-op; it must retry from 110 -> 100.
                  if (updateCalls === 2) {
                    balance = 110;
                    return { data: [], error: null };
                  }
                  if (balance === expectedPrev) {
                    balance = nextBal;
                    return { data: [{ id: 'cash' }], error: null };
                  }
                  return { data: [], error: null };
                }
              })
            })
          })
        };
      }
      return {};
    }
  };

  const ok = await writeTransactionChange(mockDb, new Map([['cash', -10]]), () => ({
    select: () => ({ single: async () => ({ data: { id: 'tx-cas' }, error: null }) })
  }));

  assert.equal(ok, true);
  assert.equal(updateCalls, 3);
  assert.ok(walletReads >= 3);
  assert.equal(balance, 100);
});
