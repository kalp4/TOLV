import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import {
  CURRENCY_PREFS_KEY,
  buildCloudCurrencyPayload,
  fetchLatestFxRates,
  loadCachedFxRates,
  loadCurrencyPrefs,
  mergeCloudCurrencyPayload,
  normalizeCurrencyCode,
  saveCurrencyPrefs
} from '../currencies';
import { isMissingColumnError } from '../ledger';
import { compactOutboxOps, createOutboxOp } from '../outbox';

export function useCurrencySync({
  userId,
  initialSettingsCurrency = 'INR',
  mountedRef,
  outboxActiveOpIdRef,
  mutateOutbox,
  broadcastSyncEvent,
  scheduleOutboxDrain,
  syncHandlersRef,
  onSettingsCurrencyChange,
  onAuthUserUpdated
}) {
  const [initialCurrencyPrefs] = useState(() =>
    loadCurrencyPrefs(normalizeCurrencyCode(initialSettingsCurrency || 'INR'))
  );
  const [homeCurrency, setHomeCurrency] = useState(initialCurrencyPrefs.homeCurrency);
  const [walletCurrencies, setWalletCurrencies] = useState(initialCurrencyPrefs.walletCurrencies);
  const [fxRatesState, setFxRatesState] = useState(() => loadCachedFxRates());

  const initialUpdatedAt = initialCurrencyPrefs.updatedAt || '';
  const currencyUpdatedAtRef = useRef(initialUpdatedAt);
  const currencyOwnerRef = useRef(initialCurrencyPrefs.ownerUserId || '');
  const cloudCurrencySyncTimerRef = useRef(null);
  const currencySnapshotRef = useRef({
    homeCurrency,
    walletCurrencies,
    updatedAt: initialUpdatedAt,
    ownerUserId: initialCurrencyPrefs.ownerUserId || ''
  });

  useEffect(() => {
    currencySnapshotRef.current = {
      homeCurrency,
      walletCurrencies,
      updatedAt: currencyUpdatedAtRef.current,
      ownerUserId: currencyOwnerRef.current
    };
  }, [homeCurrency, walletCurrencies]);

  const scheduleCloudCurrencyPushRef = useRef(null);

  const pushCurrencyPrefsNow = useCallback(
    async (overrideSnapshot = null, { queueOnFailure = true } = {}) => {
      if (!userId) return false;
      const snap = overrideSnapshot || currencySnapshotRef.current;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (queueOnFailure) scheduleCloudCurrencyPushRef.current?.(snap, { immediateQueue: true });
        return false;
      }
      const payload = buildCloudCurrencyPayload(snap);
      try {
        const tasks = [supabase.auth.updateUser({ data: { Tolv_currency_prefs: payload } })];
        if (snap.homeCurrency) {
          tasks.push(
            supabase.from('user_settings').update({ currency: snap.homeCurrency }).eq('user_id', userId)
          );
        }
        const [authRes, settingsRes] = await Promise.all(tasks);
        if (authRes?.error) throw authRes.error;
        if (authRes?.data?.user) {
          onAuthUserUpdated?.(authRes.data.user);
        }
        if (settingsRes?.error && !isMissingColumnError(settingsRes.error)) {
          throw settingsRes.error;
        }
        return true;
      } catch (err) {
        if (queueOnFailure) {
          scheduleCloudCurrencyPushRef.current?.(snap, { immediateQueue: true });
          return false;
        }
        throw err;
      }
    },
    [userId, onAuthUserUpdated]
  );

  const scheduleCloudCurrencyPush = useCallback(
    (partialOverride = {}, { immediateQueue = false } = {}) => {
      const nowIso = partialOverride.updatedAt || new Date().toISOString();
      currencyUpdatedAtRef.current = nowIso;
      if (userId) currencyOwnerRef.current = userId;
      const nextSnapshot = {
        ...currencySnapshotRef.current,
        ...partialOverride,
        updatedAt: nowIso,
        ownerUserId: userId || currencyOwnerRef.current || ''
      };
      currencySnapshotRef.current = nextSnapshot;
      saveCurrencyPrefs(nextSnapshot);
      if (!userId) return;

      const enqueueCurrOp = () => {
        const op = createOutboxOp({
          userId,
          action: 'sync_currency_prefs',
          entityId: 'currency_prefs',
          snapshot: nextSnapshot
        });
        mutateOutbox((ops) => compactOutboxOps(ops, op, { activeOpId: outboxActiveOpIdRef.current }));
        broadcastSyncEvent('outbox_updated');
        if (typeof navigator !== 'undefined' && navigator.onLine) {
          scheduleOutboxDrain(0);
        }
      };

      if (immediateQueue || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        clearTimeout(cloudCurrencySyncTimerRef.current);
        cloudCurrencySyncTimerRef.current = null;
        enqueueCurrOp();
        return;
      }
      clearTimeout(cloudCurrencySyncTimerRef.current);
      cloudCurrencySyncTimerRef.current = setTimeout(() => {
        cloudCurrencySyncTimerRef.current = null;
        enqueueCurrOp();
      }, 650);
    },
    [userId, outboxActiveOpIdRef, mutateOutbox, broadcastSyncEvent, scheduleOutboxDrain]
  );

  useEffect(() => {
    scheduleCloudCurrencyPushRef.current = scheduleCloudCurrencyPush;
  }, [scheduleCloudCurrencyPush]);

  useEffect(() => {
    if (!syncHandlersRef?.current) return undefined;
    const handlers = syncHandlersRef.current;
    handlers.syncCurrencyPrefs = (snap) => pushCurrencyPrefsNow(snap, { queueOnFailure: false });
    return () => {
      if (handlers.syncCurrencyPrefs) handlers.syncCurrencyPrefs = null;
    };
  }, [syncHandlersRef, pushCurrencyPrefsNow]);

  const flushPendingCurrencyTimer = useCallback(() => {
    if (cloudCurrencySyncTimerRef.current) {
      clearTimeout(cloudCurrencySyncTimerRef.current);
      cloudCurrencySyncTimerRef.current = null;
      scheduleCloudCurrencyPushRef.current?.(currencySnapshotRef.current, { immediateQueue: true });
    }
  }, []);

  const handleChangeHomeCurrency = useCallback(
    (nextCode) => {
      const normalized = normalizeCurrencyCode(nextCode, homeCurrency);
      if (normalized === homeCurrency) return;
      setHomeCurrency(normalized);
      onSettingsCurrencyChange?.(normalized);
      scheduleCloudCurrencyPush({ homeCurrency: normalized }, { immediateQueue: true });
    },
    [homeCurrency, onSettingsCurrencyChange, scheduleCloudCurrencyPush]
  );

  const reconcileRemoteCurrency = useCallback(
    (authRemoteCurrency, userSettings, fetchedAccounts, { authUserFresh = true } = {}) => {
      const settingsHome = userSettings?.currency
        ? normalizeCurrencyCode(userSettings.currency, 'INR')
        : '';
      const dbWalletCurrMap = {};
      fetchedAccounts.forEach((w) => {
        if (w?.id && w?.currency) {
          dbWalletCurrMap[w.id] = normalizeCurrencyCode(w.currency, settingsHome || 'INR');
        }
      });
      const isForeignLocalOwner = Boolean(
        userId && currencyOwnerRef.current && currencyOwnerRef.current !== userId
      );
      const effectiveLocal = isForeignLocalOwner
        ? {
            homeCurrency: settingsHome || 'INR',
            walletCurrencies: {},
            updatedAt: ''
          }
        : currencySnapshotRef.current;

      const authHomeRaw =
        authRemoteCurrency && typeof authRemoteCurrency === 'object'
          ? authRemoteCurrency.homeCurrency
          : '';
      const authHome = authHomeRaw ? normalizeCurrencyCode(authHomeRaw, settingsHome || 'INR') : '';
      const resolvedRemoteHome =
        (!authUserFresh && settingsHome && settingsHome !== 'INR') ||
        (!authRemoteCurrency?.updatedAt && settingsHome && settingsHome !== 'INR')
          ? settingsHome
          : authHome || settingsHome || 'INR';

      const mergedRemoteCurrency =
        authRemoteCurrency && typeof authRemoteCurrency === 'object'
          ? {
              ...authRemoteCurrency,
              homeCurrency: resolvedRemoteHome,
              walletCurrencies: {
                ...(authRemoteCurrency.walletCurrencies || {}),
                ...dbWalletCurrMap
              }
            }
          : settingsHome || Object.keys(dbWalletCurrMap).length > 0
          ? {
              homeCurrency: settingsHome || 'INR',
              walletCurrencies: dbWalletCurrMap,
              updatedAt: effectiveLocal.updatedAt || ''
            }
          : null;

      if (mergedRemoteCurrency) {
        const mergedCurrPrefs = mergeCloudCurrencyPayload(effectiveLocal, mergedRemoteCurrency);
        if (userId) currencyOwnerRef.current = userId;
        if (mergedCurrPrefs.changed || isForeignLocalOwner) {
          setHomeCurrency(mergedCurrPrefs.homeCurrency);
          setWalletCurrencies(mergedCurrPrefs.walletCurrencies);
          currencyUpdatedAtRef.current = mergedCurrPrefs.updatedAt || '';
          saveCurrencyPrefs({ ...mergedCurrPrefs, ownerUserId: userId || '' });
        } else if (userId && currencySnapshotRef.current.ownerUserId !== userId) {
          saveCurrencyPrefs({ ...mergedCurrPrefs, ownerUserId: userId });
        }
        if (mergedCurrPrefs.needsPush && !isForeignLocalOwner) {
          pushCurrencyPrefsNow(mergedCurrPrefs);
        }
        return mergedCurrPrefs.homeCurrency;
      } else if (isForeignLocalOwner) {
        currencyOwnerRef.current = userId;
        currencyUpdatedAtRef.current = '';
        setHomeCurrency('INR');
        setWalletCurrencies({});
        saveCurrencyPrefs({ homeCurrency: 'INR', walletCurrencies: {}, updatedAt: '', ownerUserId: userId });
        return 'INR';
      }
      return effectiveLocal.homeCurrency || 'INR';
    },
    [userId, pushCurrencyPrefsNow]
  );

  const handleCurrencyStorageEvent = useCallback((event) => {
    if (event.key !== CURRENCY_PREFS_KEY) return false;
    const nextPrefs = loadCurrencyPrefs();
    setHomeCurrency(nextPrefs.homeCurrency);
    setWalletCurrencies(nextPrefs.walletCurrencies);
    currencyUpdatedAtRef.current = nextPrefs.updatedAt || '';
    currencyOwnerRef.current = nextPrefs.ownerUserId || '';
    return true;
  }, []);

  useEffect(() => {
    let cancelled = false;
    const syncRatesIfStale = () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const current = loadCachedFxRates();
      if (current.isFresh) return;
      fetchLatestFxRates().then((next) => {
        if (!cancelled && mountedRef.current && next?.rates) setFxRatesState(next);
      });
    };

    syncRatesIfStale();
    const onFocusOrOnline = () => syncRatesIfStale();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') syncRatesIfStale();
    };
    window.addEventListener('online', onFocusOrOnline);
    window.addEventListener('focus', onFocusOrOnline);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      window.removeEventListener('online', onFocusOrOnline);
      window.removeEventListener('focus', onFocusOrOnline);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearTimeout(cloudCurrencySyncTimerRef.current);
    };
  }, [mountedRef]);

  return {
    homeCurrency,
    walletCurrencies,
    setWalletCurrencies,
    currencySnapshotRef,
    fxRatesState,
    scheduleCloudCurrencyPush,
    flushPendingCurrencyTimer,
    handleChangeHomeCurrency,
    reconcileRemoteCurrency,
    handleCurrencyStorageEvent
  };
}
