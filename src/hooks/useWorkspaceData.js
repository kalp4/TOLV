import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import { DEFAULT_ACCOUNTS_TEMPLATE, DEFAULT_CATEGORIES_TEMPLATE, SEEDED_KEY_PREFIX } from '../constants';
import { enrichAccountsWithCurrency, loadCurrencyPrefs, normalizeCurrencyCode } from '../currencies';
import {
  cleanCategoryString,
  findMatchingCategoryObj,
  parseShortcutCategoryTag
} from '../analytics';
import {
  getCachedRpcCapability,
  isMissingRpcError,
  resetRpcCapabilityCache,
  setCachedRpcCapability,
  sortTransactionsDesc
} from '../ledger';
import {
  applyOutboxOverlay,
  getOutboxOpToken,
  getPendingEntitySets,
  readUserOutbox,
  reconcileCachedWorkspace
} from '../outbox';
import {
  readFullWorkspaceIdb,
  readHotCachedWorkspace,
  writeFullWorkspaceIdb,
  writeHotCachedWorkspace
} from '../storage';
import {
  getTodayDateString,
  mergeTransactionsHeadWithOlder,
  readSyncWatermark,
  writeSyncWatermark
} from './workspaceHelpers';

const FOCUS_REFETCH_COOLDOWN_MS = 15000;
const FULL_SYNC_INTERVAL_MS = 30 * 60000;
const AUTH_USER_REFRESH_COOLDOWN_MS = 15 * 60000;
const COLD_BOOT_PAGE_SIZE = 400;
const WARM_HEAD_SIZE = 250;
const TX_PAGE_SIZE = 1000;
const TX_MAX_ROWS = 25000;

const DEFAULT_SETTINGS = { currency: '₹', shortcut_token: '' };

function extractServerTxs(snapshot) {
  return Array.isArray(snapshot?.transactions)
    ? snapshot.transactions.filter(
        (tx) => !tx?.pendingSync && !String(tx?.id || '').startsWith('temp-')
      )
    : [];
}

function loadUserSwitchSnapshot(uid) {
  if (!uid) {
    return {
      settings: { ...DEFAULT_SETTINGS },
      wallets: [],
      categories: [],
      transactions: [],
      serverTxs: [],
      serverWallets: []
    };
  }
  const hot = readHotCachedWorkspace();
  const userHot = hot?.userId === uid ? hot : null;
  let userOps = [];
  try {
    userOps = readUserOutbox(uid);
  } catch {
    userOps = [];
  }
  const reconciled = reconcileCachedWorkspace(userHot, userOps);
  const localPrefs = loadCurrencyPrefs();
  return {
    settings: userHot?.settings || {
      ...DEFAULT_SETTINGS,
      currency: localPrefs.homeCurrency || DEFAULT_SETTINGS.currency
    },
    wallets: reconciled.wallets,
    categories: reconciled.categories,
    transactions: reconciled.transactions,
    serverTxs: extractServerTxs(userHot),
    serverWallets: Array.isArray(userHot?.wallets) ? userHot.wallets : []
  };
}

export function useWorkspaceData({
  session,
  userId,
  cachedWorkspace,
  outbox,
  mountedRef,
  dataVersionRef,
  committedEpochRef,
  outboxRef,
  flushingOutboxRef,
  broadcastSyncEvent,
  withUserLedgerLock = (task) => task(),
  scheduleOutboxDrain,
  flushOutbox,
  homeCurrency,
  walletCurrencies,
  reconcileRemoteCurrency,
  reconcileRemoteTheme,
  userSettingsHasThemePrefsRef,
  setThemeSyncStatus,
  handleThemeStorageEvent,
  handleCurrencyStorageEvent,
  flushPendingThemeTimer,
  flushPendingCurrencyTimer,
  onSettingsCurrencyChangeRef,
  onAuthUserUpdatedRef,
  onWalletsSyncedRef,
  onOpCommittedRef,
  onOpCommittedExtraRef,
  onPermanentErrorRef,
  onSiblingSyncRef,
  onStorageKeySyncRef,
  onDateRolloverRef
}) {
  const [settings, setSettings] = useState(
    () =>
      cachedWorkspace?.settings || {
        ...DEFAULT_SETTINGS,
        currency: loadCurrencyPrefs().homeCurrency || DEFAULT_SETTINGS.currency
      }
  );
  const [initialLedger] = useState(() => reconcileCachedWorkspace(cachedWorkspace, outbox));
  const [rawAccounts, setAccounts] = useState(initialLedger.wallets);
  const accounts = useMemo(
    () => enrichAccountsWithCurrency(rawAccounts, walletCurrencies, homeCurrency),
    [rawAccounts, walletCurrencies, homeCurrency]
  );
  const [categories, setCategories] = useState(initialLedger.categories);
  const [transactions, setTransactions] = useState(initialLedger.transactions);
  const [isSyncing, setIsSyncing] = useState(false);
  const [dbError, setDbError] = useState('');
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));

  const activeUserIdRef = useRef(userId);
  const hydratedUserIdRef = useRef(userId);
  const syncInFlightRef = useRef(false);
  const pendingForceFetchRef = useRef(false);
  const backfillInFlightRef = useRef(false);
  const hasServerSyncRef = useRef(false);
  const seedingDoneRef = useRef(false);
  const lastFetchAtRef = useRef(0);
  const lastFullSyncAtRef = useRef(0);
  const lastAuthCheckAtRef = useRef(0);
  const lastKnownDateRef = useRef(getTodayDateString());
  const walletsHasCurrencyColumnRef = useRef(false);
  const txHasToAmountColumnRef = useRef(false);
  const latestSnapshotRef = useRef(null);
  const sessionUserRef = useRef(session?.user || null);
  const homeCurrencyRef = useRef(homeCurrency);
  const activeAccountsRef = useRef(accounts);
  const activeCategoriesRef = useRef(categories);
  const activeTransactionsRef = useRef(transactions);
  const [initialServerTxs] = useState(() => extractServerTxs(cachedWorkspace));
  const serverTxsRef = useRef(initialServerTxs);
  const serverTxCountRef = useRef(initialServerTxs.length);
  const serverWalletsRef = useRef(
    Array.isArray(cachedWorkspace?.wallets) ? cachedWorkspace.wallets : []
  );

  useEffect(() => {
    sessionUserRef.current = session?.user || null;
  }, [session?.user]);

  useEffect(() => {
    homeCurrencyRef.current = homeCurrency;
  }, [homeCurrency]);

  useEffect(() => {
    activeAccountsRef.current = accounts;
  }, [accounts]);

  useEffect(() => {
    activeCategoriesRef.current = categories;
  }, [categories]);

  useEffect(() => {
    activeTransactionsRef.current = transactions;
  }, [transactions]);

  useEffect(() => {
    onSettingsCurrencyChangeRef.current = (normalized) => {
      setSettings((prev) => ({ ...prev, currency: normalized }));
    };

    if (onAuthUserUpdatedRef) {
      onAuthUserUpdatedRef.current = (updatedUser) => {
        if (updatedUser) {
          sessionUserRef.current = updatedUser;
          lastAuthCheckAtRef.current = Date.now();
        }
      };
    }

    onStorageKeySyncRef.current = (event) =>
      Boolean(handleThemeStorageEvent(event) || handleCurrencyStorageEvent(event));

    onSiblingSyncRef.current = (nextOps) => {
      if (!userId || !mountedRef.current || activeUserIdRef.current !== userId) return;
      const hot = readHotCachedWorkspace();
      if (hot?.userId === userId && Array.isArray(hot.transactions)) {
        const reconciled = reconcileCachedWorkspace(hot, nextOps);
        setAccounts(reconciled.wallets);
        if (Array.isArray(reconciled.categories)) setCategories(reconciled.categories);
        if (hot.settings) setSettings(hot.settings);
        setTransactions(reconciled.transactions);
      }
    };

    onOpCommittedRef.current = (nextOp, remainingOps, pendingSets) => {
      const { pendingTxIds, pendingWalletIds, pendingCategoryIds } = pendingSets;
      setTransactions((prev) =>
        prev.map((tx) =>
          tx.pendingSync && !pendingTxIds.has(tx.id) ? { ...tx, pendingSync: false } : tx
        )
      );
      setAccounts((prev) =>
        prev.map((w) =>
          w.pendingSync && !pendingWalletIds.has(w.id) ? { ...w, pendingSync: false } : w
        )
      );
      setCategories((prev) =>
        prev.map((c) =>
          c.pendingSync && !pendingCategoryIds.has(c.id) ? { ...c, pendingSync: false } : c
        )
      );
      onOpCommittedExtraRef.current?.(nextOp, remainingOps, pendingSets);

      if (
        nextOp.action === 'sync_theme_prefs' &&
        !remainingOps.some((o) => o.action === 'sync_theme_prefs')
      ) {
        if (mountedRef.current) setThemeSyncStatus('synced');
      }
      if (!remainingOps.some((o) => o.permanentError) && mountedRef.current) {
        setDbError('');
      }
    };

    onPermanentErrorRef.current = (message) => {
      setDbError(message);
    };
  }, [
    userId,
    mountedRef,
    handleThemeStorageEvent,
    handleCurrencyStorageEvent,
    setThemeSyncStatus,
    onSettingsCurrencyChangeRef,
    onAuthUserUpdatedRef,
    onStorageKeySyncRef,
    onSiblingSyncRef,
    onOpCommittedRef,
    onOpCommittedExtraRef,
    onPermanentErrorRef
  ]);

  // Hydrate full ledger history asynchronously from IndexedDB while preserving any early user mutations.
  useEffect(() => {
    if (!userId) return undefined;
    let cancelled = false;
    readFullWorkspaceIdb(userId).then((idbCache) => {
      if (cancelled || !mountedRef.current || activeUserIdRef.current !== userId || !idbCache) return;
      if (hasServerSyncRef.current && lastFullSyncAtRef.current > 0) return;
      if (
        !Array.isArray(idbCache.transactions) ||
        idbCache.transactions.length <= activeTransactionsRef.current.length
      ) {
        return;
      }
      const liveOpsForIdb = readUserOutbox(userId);
      const deletedTxIds = new Set(
        liveOpsForIdb.filter((op) => op.action === 'delete_tx').map((op) => op.txId)
      );
      const deletedWalletIds = new Set(
        liveOpsForIdb.filter((op) => op.action === 'delete_wallet').map((op) => op.walletId)
      );
      const filteredIdbTxs = idbCache.transactions.filter(
        (tx) => !deletedTxIds.has(tx?.id) && !deletedWalletIds.has(tx?.wallet_id)
      );
      const mergedTx = mergeTransactionsHeadWithOlder(
        activeTransactionsRef.current,
        filteredIdbTxs
      );
      const usingActiveWallets = activeAccountsRef.current.length > 0;
      const reconciled = reconcileCachedWorkspace(
        {
          ...idbCache,
          wallets: usingActiveWallets ? activeAccountsRef.current : idbCache.wallets,
          categories:
            activeCategoriesRef.current.length > 0
              ? activeCategoriesRef.current
              : idbCache.categories,
          transactions: mergedTx,
          appliedOutboxTokens: usingActiveWallets
            ? Array.from(
                new Set([
                  ...(Array.isArray(latestSnapshotRef.current?.appliedOutboxTokens)
                    ? latestSnapshotRef.current.appliedOutboxTokens
                    : []),
                  ...outboxRef.current.map((op) => getOutboxOpToken(op))
                ])
              )
            : Array.isArray(idbCache.appliedOutboxTokens)
            ? idbCache.appliedOutboxTokens
            : null
        },
        liveOpsForIdb
      );
      setAccounts(reconciled.wallets);
      if (Array.isArray(reconciled.categories) && reconciled.categories.length > 0) {
        setCategories(reconciled.categories);
      }
      if (idbCache.settings) setSettings(idbCache.settings);
      setTransactions(reconciled.transactions);
      serverTxsRef.current = reconciled.transactions.filter((tx) => !tx?.pendingSync);
      serverTxCountRef.current = Math.max(serverTxCountRef.current, serverTxsRef.current.length);
    });
    return () => {
      cancelled = true;
    };
  }, [userId, mountedRef, outboxRef]);

  useEffect(() => {
    if (!session?.user?.id || hydratedUserIdRef.current !== session.user.id) return undefined;
    const snapshot = {
      userId: session.user.id,
      userEmail: session.user.email || '',
      userMetadata: session.user.user_metadata || {},
      settings,
      wallets: accounts,
      categories,
      transactions,
      appliedOutboxTokens: outbox.map((op) => getOutboxOpToken(op))
    };
    latestSnapshotRef.current = snapshot;
    let idleHandle = null;
    const persistTimer = setTimeout(() => {
      writeHotCachedWorkspace(snapshot);
      if (typeof requestIdleCallback === 'function') {
        idleHandle = requestIdleCallback(() => writeFullWorkspaceIdb(snapshot), { timeout: 1200 });
      } else {
        writeFullWorkspaceIdb(snapshot);
      }
    }, 220);
    return () => {
      clearTimeout(persistTimer);
      if (idleHandle !== null && typeof cancelIdleCallback === 'function') {
        cancelIdleCallback(idleHandle);
      }
    };
  }, [
    session?.user?.id,
    session?.user?.email,
    session?.user?.user_metadata,
    settings,
    accounts,
    categories,
    transactions,
    outbox
  ]);

  // Reset workspace state and sync refs cleanly whenever the active userId changes.
  useEffect(() => {
    if (hydratedUserIdRef.current === userId) return;
    activeUserIdRef.current = userId;
    hydratedUserIdRef.current = userId;

    syncInFlightRef.current = false;
    pendingForceFetchRef.current = false;
    backfillInFlightRef.current = false;
    hasServerSyncRef.current = false;
    seedingDoneRef.current = false;
    lastFetchAtRef.current = 0;
    lastFullSyncAtRef.current = 0;
    lastAuthCheckAtRef.current = 0;
    walletsHasCurrencyColumnRef.current = false;
    txHasToAmountColumnRef.current = false;
    latestSnapshotRef.current = null;

    const next = loadUserSwitchSnapshot(userId);
    activeAccountsRef.current = next.wallets;
    activeCategoriesRef.current = next.categories;
    activeTransactionsRef.current = next.transactions;
    serverTxsRef.current = next.serverTxs;
    serverTxCountRef.current = next.serverTxs.length;
    serverWalletsRef.current = next.serverWallets;

    setIsSyncing(false);
    setDbError('');
    setSettings(next.settings);
    setAccounts(next.wallets);
    setCategories(next.categories);
    setTransactions(next.transactions);
  }, [userId]);

  // Flush hot local cache & pending debounced preference timers when tab backgrounds.
  useEffect(() => {
    if (!userId) return undefined;
    const flushLocalState = () => {
      if (latestSnapshotRef.current && latestSnapshotRef.current.userId === userId) {
        writeHotCachedWorkspace(latestSnapshotRef.current);
      }
      flushPendingThemeTimer();
      flushPendingCurrencyTimer();
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') flushLocalState();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flushLocalState);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flushLocalState);
    };
  }, [userId, flushPendingThemeTimer, flushPendingCurrencyTimer]);

  const flushShortcutPatches = useCallback(
    (uid, patches) => {
      if (!uid || !Array.isArray(patches) || patches.length === 0) return;
      withUserLedgerLock(async () => {
        let appliedCount = 0;
        for (let i = 0; i < patches.length; i += 5) {
          if (!mountedRef.current || activeUserIdRef.current !== uid) return;
          const livePending = getPendingEntitySets(readUserOutbox(uid)).pendingTxIds;
          const safeChunk = patches.slice(i, i + 5).filter((u) => !livePending.has(u.id));
          if (safeChunk.length === 0) continue;
          const results = await Promise.all(
            safeChunk.map((u) =>
              supabase
                .from('transactions')
                .update({ category_id: u.category_id, note: u.note })
                .eq('id', u.id)
                .eq('user_id', uid)
            )
          );
          appliedCount += results.filter((res) => !res?.error).length;
        }
        if (appliedCount > 0 && mountedRef.current && activeUserIdRef.current === uid) {
          committedEpochRef.current += 1;
          dataVersionRef.current += 1;
        }
      }).catch(() => {});
    },
    [withUserLedgerLock, mountedRef, committedEpochRef, dataVersionRef]
  );

  const reconcileShortcutNotes = useCallback(
    (rows, activeCategories, uid = activeUserIdRef.current, collectPatches = null) => {
      const { pendingTxIds } = uid ? getPendingEntitySets(readUserOutbox(uid)) : { pendingTxIds: new Set() };
      const fallbackCategoryId = activeCategories[0]?.id;
      const shortcutReconciliations = collectPatches || [];
      const mapped = rows.map((tx) => {
        if (!tx || pendingTxIds.has(tx.id)) return tx;
        const { cleanNote, tagCategoryName } = parseShortcutCategoryTag(tx.note);
        if (tagCategoryName) {
          const matched = findMatchingCategoryObj(tagCategoryName, activeCategories);
          const nextCatId = matched ? matched.id : tx.category_id;
          if (nextCatId !== tx.category_id || cleanNote !== tx.note) {
            shortcutReconciliations.push({ id: tx.id, category_id: nextCatId, note: cleanNote });
            return { ...tx, category_id: nextCatId, note: cleanNote };
          }
        } else if (tx.source === 'shortcut' && tx.category_id === fallbackCategoryId && cleanNote) {
          const inferred = findMatchingCategoryObj(cleanNote, activeCategories);
          if (inferred && inferred.id !== fallbackCategoryId) {
            const strippedNote =
              cleanCategoryString(cleanNote) === cleanCategoryString(inferred.name) ? '' : cleanNote;
            shortcutReconciliations.push({ id: tx.id, category_id: inferred.id, note: strippedNote });
            return { ...tx, category_id: inferred.id, note: strippedNote };
          }
        }
        return tx;
      });

      if (!collectPatches && shortcutReconciliations.length > 0 && uid) {
        flushShortcutPatches(uid, shortcutReconciliations);
      }
      return mapped;
    },
    [flushShortcutPatches]
  );

  const backfillOlderPagesInBackground = useCallback(
    async (
      uid,
      startOffset,
      initialCommittedEpoch,
      activeCategories,
      { fullReconcile = false } = {}
    ) => {
      if (backfillInFlightRef.current) return;
      backfillInFlightRef.current = true;
      try {
        let olderRows = [];
        const shortcutPatches = [];
        for (let offset = startOffset; offset < TX_MAX_ROWS; offset += TX_PAGE_SIZE) {
          if (
            !mountedRef.current ||
            activeUserIdRef.current !== uid ||
            (typeof navigator !== 'undefined' && !navigator.onLine)
          ) {
            return;
          }
          const txRes = await supabase
            .from('transactions')
            .select('*')
            .eq('user_id', uid)
            .order('created_at', { ascending: false })
            .range(offset, offset + TX_PAGE_SIZE - 1);
          if (!mountedRef.current || activeUserIdRef.current !== uid) return;
          if (txRes.error) return;
          const batch = Array.isArray(txRes.data) ? txRes.data : [];
          if (batch.length > 0) {
            olderRows = olderRows.concat(reconcileShortcutNotes(batch, activeCategories, uid, shortcutPatches));
          }
          if (batch.length < TX_PAGE_SIZE) break;
        }

        if (
          !mountedRef.current ||
          activeUserIdRef.current !== uid ||
          committedEpochRef.current !== initialCommittedEpoch
        ) {
          return;
        }

        const baseServerTxs = fullReconcile
          ? sortTransactionsDesc([...serverTxsRef.current.slice(0, startOffset), ...olderRows])
          : mergeTransactionsHeadWithOlder(serverTxsRef.current, olderRows);
        serverTxsRef.current = baseServerTxs;
        serverTxCountRef.current = baseServerTxs.length;
        lastFullSyncAtRef.current = Date.now();

        const currentOutbox = readUserOutbox(uid);
        const overlaid = applyOutboxOverlay(
          {
            wallets: serverWalletsRef.current,
            categories: activeCategories,
            transactions: baseServerTxs
          },
          currentOutbox
        );
        dataVersionRef.current += 1;
        setAccounts(overlaid.wallets);
        setTransactions(overlaid.transactions);
        flushShortcutPatches(uid, shortcutPatches);
        broadcastSyncEvent('workspace_synced');
      } finally {
        if (activeUserIdRef.current === uid) {
          backfillInFlightRef.current = false;
        }
      }
    },
    [
      mountedRef,
      committedEpochRef,
      dataVersionRef,
      reconcileShortcutNotes,
      flushShortcutPatches,
      broadcastSyncEvent
    ]
  );

  const fetchWorkspaceDataRef = useRef(null);

  const fetchWorkspaceData = useCallback(
    async (uid, { force = false, recheckCapabilities = false } = {}) => {
      if (!uid || activeUserIdRef.current !== uid) return false;
      if (syncInFlightRef.current) {
        if (force) pendingForceFetchRef.current = true;
        return false;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setIsOnline(false);
        return false;
      }

      const nowMs = Date.now();
      if (!force && nowMs - lastFetchAtRef.current < FOCUS_REFETCH_COOLDOWN_MS) return false;

      if (recheckCapabilities) resetRpcCapabilityCache();
      syncInFlightRef.current = true;
      setIsSyncing(true);
      if (force) setDbError('');

      try {
        let queueSyncError = null;
        const currentOps = readUserOutbox(uid);
        if (force && currentOps.length > 0) {
          try {
            await flushOutbox({ ignoreBackoff: true });
          } catch (error) {
            queueSyncError = error;
          }
        } else if (flushingOutboxRef.current) {
          try {
            await flushingOutboxRef.current;
          } catch {}
        } else if (
          currentOps.some(
            (op) => !op.permanentError && (!op.notBefore || Date.now() >= op.notBefore)
          )
        ) {
          scheduleOutboxDrain(0);
        }
        if (!mountedRef.current || activeUserIdRef.current !== uid) return false;

        // Tiny ~200-byte change digest check avoids downloading rows when nothing changed on Supabase.
        const postFlushOps = readUserOutbox(uid);
        const canCheckDigest =
          hasServerSyncRef.current &&
          postFlushOps.length === 0 &&
          getCachedRpcCapability('get_workspace_sync_digest') !== false;

        if (canCheckDigest) {
          const digestRes = await supabase.rpc('get_workspace_sync_digest');
          if (!mountedRef.current || activeUserIdRef.current !== uid) return false;
          if (!digestRes.error && digestRes.data) {
            setCachedRpcCapability('get_workspace_sync_digest', true);
            const savedWatermark = readSyncWatermark(uid);
            const incomingWatermark = JSON.stringify(digestRes.data);
            if (savedWatermark && savedWatermark === incomingWatermark) {
              lastFetchAtRef.current = Date.now();
              return true;
            }
          } else if (isMissingRpcError(digestRes.error)) {
            setCachedRpcCapability('get_workspace_sync_digest', false);
          }
        }

        const committedEpochBefore = committedEpochRef.current;
        const isWarmRefresh = hasServerSyncRef.current && serverTxsRef.current.length > 0;
        const needFullReconcile =
          !isWarmRefresh || Date.now() - lastFullSyncAtRef.current > FULL_SYNC_INTERVAL_MS;
        const headLimit = isWarmRefresh ? WARM_HEAD_SIZE : COLD_BOOT_PAGE_SIZE;

        const needAuthUser =
          force ||
          !lastAuthCheckAtRef.current ||
          Date.now() - lastAuthCheckAtRef.current > AUTH_USER_REFRESH_COOLDOWN_MS ||
          !userSettingsHasThemePrefsRef.current;

        const [settingsRes, accountsRes, categoriesRes, headTxRes, authUserRes] =
          await Promise.all([
            supabase.from('user_settings').select('*').eq('user_id', uid).maybeSingle(),
            supabase
              .from('wallets')
              .select('*')
              .eq('user_id', uid)
              .order('created_at', { ascending: true }),
            supabase
              .from('categories')
              .select('*')
              .eq('user_id', uid)
              .order('created_at', { ascending: true }),
            supabase
              .from('transactions')
              .select('*', { count: 'exact' })
              .eq('user_id', uid)
              .order('created_at', { ascending: false })
              .range(0, headLimit - 1),
            needAuthUser
              ? supabase.auth.getUser().catch(() => ({ data: { user: sessionUserRef.current } }))
              : Promise.resolve({ data: { user: sessionUserRef.current } })
          ]);

        if (!mountedRef.current || activeUserIdRef.current !== uid) return false;
        if (settingsRes.error) throw settingsRes.error;
        if (accountsRes.error) throw accountsRes.error;
        if (categoriesRes.error) throw categoriesRes.error;
        if (headTxRes.error) throw headTxRes.error;
        if (needAuthUser && authUserRes?.data?.user) lastAuthCheckAtRef.current = Date.now();

        let userSettings = settingsRes.data;
        if (!userSettings) {
          const { data: created, error: insertError } = await supabase
            .from('user_settings')
            .upsert([{ user_id: uid, currency: normalizeCurrencyCode(homeCurrencyRef.current, 'INR') }], {
              onConflict: 'user_id',
              ignoreDuplicates: true
            })
            .select()
            .maybeSingle();
          if (insertError) throw insertError;
          if (created) {
            userSettings = created;
          } else {
            const { data: existing } = await supabase
              .from('user_settings')
              .select('*')
              .eq('user_id', uid)
              .maybeSingle();
            userSettings = existing;
          }
        }

        let fetchedTx = Array.isArray(headTxRes.data) ? headTxRes.data : [];
        const totalServerCount =
          typeof headTxRes.count === 'number' && headTxRes.count >= fetchedTx.length
            ? headTxRes.count
            : fetchedTx.length;

        let fetchedAccounts = Array.isArray(accountsRes.data) ? accountsRes.data : [];
        let fetchedCategories = Array.isArray(categoriesRes.data) ? categoriesRes.data : [];

        const seededKey = `${SEEDED_KEY_PREFIX}${uid}`;
        const alreadySeeded = (() => {
          try {
            return localStorage.getItem(seededKey) === '1';
          } catch {
            return false;
          }
        })();

        if (!mountedRef.current || activeUserIdRef.current !== uid) return false;
        if (!seedingDoneRef.current) {
          if (!alreadySeeded && fetchedAccounts.length === 0 && totalServerCount === 0) {
            const { data: seededAccounts, error } = await supabase
              .from('wallets')
              .insert(DEFAULT_ACCOUNTS_TEMPLATE.map((item) => ({ ...item, user_id: uid })))
              .select();
            if (error) throw error;
            if (Array.isArray(seededAccounts) && seededAccounts.length > 0) {
              fetchedAccounts = seededAccounts;
            }
          }

          if (!mountedRef.current || activeUserIdRef.current !== uid) return false;
          if (!alreadySeeded && fetchedCategories.length === 0 && totalServerCount === 0) {
            const { data: seededCats, error } = await supabase
              .from('categories')
              .insert(DEFAULT_CATEGORIES_TEMPLATE.map((item) => ({ ...item, user_id: uid })))
              .select();
            if (error) throw error;
            if (Array.isArray(seededCats) && seededCats.length > 0) {
              fetchedCategories = seededCats;
            }
          }

          if (!mountedRef.current || activeUserIdRef.current !== uid) return false;
          if (
            fetchedAccounts.length > 0 ||
            fetchedCategories.length > 0 ||
            totalServerCount > 0
          ) {
            seedingDoneRef.current = true;
            try {
              localStorage.setItem(seededKey, '1');
            } catch {}
          }
        }

        const headShortcutPatches = [];
        fetchedTx = reconcileShortcutNotes(fetchedTx, fetchedCategories, uid, headShortcutPatches);

        if (!mountedRef.current || activeUserIdRef.current !== uid) return false;
        // If an outbox write committed concurrently mid-fetch, schedule a quick re-pull instead of merging a stale snapshot.
        if (committedEpochRef.current !== committedEpochBefore || flushingOutboxRef.current) {
          setTimeout(() => {
            if (mountedRef.current && activeUserIdRef.current === uid) {
              fetchWorkspaceDataRef.current?.(uid, { force: true });
            }
          }, 150);
          return false;
        }

        if (userSettings) {
          if (
            !userSettings.shortcut_token &&
            typeof crypto !== 'undefined' &&
            typeof crypto.getRandomValues === 'function'
          ) {
            const generatedToken = Array.from(crypto.getRandomValues(new Uint8Array(16)))
              .map((byte) => byte.toString(16).padStart(2, '0'))
              .join('');
            userSettings = { ...userSettings, shortcut_token: generatedToken };
            supabase
              .from('user_settings')
              .update({ shortcut_token: generatedToken })
              .eq('user_id', uid)
              .then(
                () => {},
                () => {}
              );
          }
          if (userSettings) {
            userSettingsHasThemePrefsRef.current = Object.prototype.hasOwnProperty.call(
              userSettings,
              'theme_prefs'
            );
          }
        }
        walletsHasCurrencyColumnRef.current = fetchedAccounts.some((w) =>
          Object.prototype.hasOwnProperty.call(w, 'currency')
        );
        txHasToAmountColumnRef.current = fetchedTx.some((tx) =>
          Object.prototype.hasOwnProperty.call(tx, 'to_amount')
        );

        const reconciledHome = reconcileRemoteCurrency(
          authUserRes?.data?.user?.user_metadata?.Tolv_currency_prefs,
          userSettings,
          fetchedAccounts,
          { authUserFresh: needAuthUser }
        );
        if (userSettings) {
          setSettings({
            currency: reconciledHome || userSettings.currency || '₹',
            shortcut_token: userSettings.shortcut_token || ''
          });
        }
        reconcileRemoteTheme(
          authUserRes?.data?.user?.user_metadata?.Tolv_theme_prefs,
          userSettings?.theme_prefs
        );

        const mergedServerTxs =
          totalServerCount <= fetchedTx.length
            ? sortTransactionsDesc(fetchedTx)
            : mergeTransactionsHeadWithOlder(fetchedTx, serverTxsRef.current);

        const prevCount = serverTxCountRef.current;
        const countShrankUnexpectedly =
          totalServerCount < prevCount && totalServerCount > fetchedTx.length;
        serverWalletsRef.current = fetchedAccounts;
        serverTxsRef.current = mergedServerTxs;
        serverTxCountRef.current = totalServerCount;

        if (totalServerCount <= fetchedTx.length) {
          lastFullSyncAtRef.current = Date.now();
        }

        const latestOutbox = readUserOutbox(uid);
        const overlaid = applyOutboxOverlay(
          {
            wallets: fetchedAccounts,
            categories: fetchedCategories,
            transactions: mergedServerTxs
          },
          latestOutbox
        );

        hasServerSyncRef.current = true;
        dataVersionRef.current += 1;
        lastFetchAtRef.current = Date.now();
        setAccounts(overlaid.wallets);
        setCategories(overlaid.categories);
        setTransactions(overlaid.transactions);
        flushShortcutPatches(uid, headShortcutPatches);
        onWalletsSyncedRef.current?.(overlaid.wallets);
        broadcastSyncEvent('workspace_synced');

        // Stream remaining history pages quietly in background when needed without blocking initial render.
        if (
          totalServerCount > fetchedTx.length &&
          (needFullReconcile || countShrankUnexpectedly || mergedServerTxs.length < totalServerCount)
        ) {
          backfillOlderPagesInBackground(
            uid,
            fetchedTx.length,
            committedEpochRef.current,
            overlaid.categories,
            { fullReconcile: countShrankUnexpectedly || needFullReconcile }
          );
        } else if (
          latestOutbox.length === 0 &&
          getCachedRpcCapability('get_workspace_sync_digest') === true
        ) {
          supabase
            .rpc('get_workspace_sync_digest')
            .then(({ data }) => {
              if (data && activeUserIdRef.current === uid) writeSyncWatermark(uid, data);
            })
            .catch(() => {});
        }

        if (queueSyncError) throw queueSyncError;
        return latestOutbox.length === 0;
      } catch (error) {
        if (mountedRef.current && activeUserIdRef.current === uid) {
          setDbError(String(error?.message || 'Database connection failed'));
        }
        return false;
      } finally {
        if (activeUserIdRef.current === uid) {
          syncInFlightRef.current = false;
          if (mountedRef.current) setIsSyncing(false);
          if (pendingForceFetchRef.current) {
            pendingForceFetchRef.current = false;
            if (mountedRef.current) {
              setTimeout(() => {
                if (mountedRef.current && activeUserIdRef.current === uid) {
                  fetchWorkspaceDataRef.current?.(uid, { force: true });
                }
              }, 0);
            }
          }
        }
      }
    },
    [
      mountedRef,
      dataVersionRef,
      committedEpochRef,
      flushingOutboxRef,
      flushOutbox,
      scheduleOutboxDrain,
      reconcileShortcutNotes,
      flushShortcutPatches,
      backfillOlderPagesInBackground,
      reconcileRemoteCurrency,
      reconcileRemoteTheme,
      userSettingsHasThemePrefsRef,
      onWalletsSyncedRef,
      broadcastSyncEvent
    ]
  );

  useEffect(() => {
    fetchWorkspaceDataRef.current = fetchWorkspaceData;
  }, [fetchWorkspaceData]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      if (userId) {
        flushOutbox({ ignoreBackoff: true }).catch(() => {});
        fetchWorkspaceData(userId, { force: true });
      }
    };
    const onOffline = () => {
      setIsOnline(false);
      setThemeSyncStatus('offline');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [userId, flushOutbox, fetchWorkspaceData, setThemeSyncStatus]);

  useEffect(() => {
    if (!userId) return undefined;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled || activeUserIdRef.current !== userId) return;
      if (readUserOutbox(userId).length > 0 && navigator.onLine) {
        scheduleOutboxDrain(0);
      }
      fetchWorkspaceData(userId, { force: true });
    });
    return () => {
      cancelled = true;
    };
  }, [userId, scheduleOutboxDrain, fetchWorkspaceData]);

  useEffect(() => {
    if (!userId) return undefined;
    const syncRolloverDate = () => {
      const currentToday = getTodayDateString();
      if (currentToday !== lastKnownDateRef.current) {
        const previousToday = lastKnownDateRef.current;
        lastKnownDateRef.current = currentToday;
        onDateRolloverRef.current?.(previousToday, currentToday);
      }
    };
    const onResume = () => {
      if (document.visibilityState !== 'visible') return;
      syncRolloverDate();
      if (readUserOutbox(userId).length > 0 && navigator.onLine) {
        scheduleOutboxDrain(0);
      }
      fetchWorkspaceData(userId);
    };
    const rolloverTimer = setInterval(() => {
      if (document.visibilityState === 'visible') syncRolloverDate();
    }, 60000);
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      clearInterval(rolloverTimer);
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [userId, scheduleOutboxDrain, fetchWorkspaceData, onDateRolloverRef]);

  return {
    settings,
    setSettings,
    rawAccounts,
    setAccounts,
    accounts,
    categories,
    setCategories,
    transactions,
    setTransactions,
    isSyncing,
    dbError,
    setDbError,
    isOnline,
    txHasToAmountColumnRef,
    walletsHasCurrencyColumnRef,
    fetchWorkspaceData,
    reconcileShortcutNotes
  };
}
