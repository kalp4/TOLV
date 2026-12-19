import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import { NAV_TABS, PRIVACY_KEY, SAVED_ACCOUNTS_KEY, SOUND_KEY } from '../constants';
import { getCurrencyMeta, normalizeCurrencyCode, roundForCurrency } from '../currencies';
import { createDayGroupFormatter, getPersonalExpenseAmount, getTransferReceiveAmount, isSettlementTx } from '../analytics';
import { readHotCachedWorkspace } from '../storage';
import { playDelete, playError, playQuickChip, playSuccess, playTabSwitch, setSoundEnabled, unlockAudio } from '../sounds';
import { KeypadStateContext, LedgerStateContext, UiStateContext, WorkspaceActionsContext } from './workspaceContexts';
import { formatLocalDate, getTodayDateString, mergeSavedProfileList } from '../hooks/workspaceHelpers';
import { useOutboxSync } from '../hooks/useOutboxSync';
import { useThemeSync } from '../hooks/useThemeSync';
import { useCurrencySync } from '../hooks/useCurrencySync';
import { useWorkspaceData } from '../hooks/useWorkspaceData';
import { useTransactionActions } from '../hooks/useTransactionActions';
import { useReminderSync } from '../hooks/useReminderSync';

const ACTIVITY_PAGE_STEP = 80;

export function WorkspaceProvider({
  session,
  isAuthChecking,
  isLoggingIn,
  setIsLoggingIn,
  loginError,
  setLoginError,
  children
}) {
  const userId = session?.user?.id;
  const cachedWorkspace = useMemo(() => {
    const cache = readHotCachedWorkspace();
    return userId && cache?.userId === userId ? cache : null;
  }, [userId]);

  const [savedProfiles, setSavedProfiles] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(SAVED_ACCOUNTS_KEY) || '[]');
      const cleaned = Array.isArray(stored) ? stored.filter((item) => typeof item?.email === 'string') : [];
      return session?.user ? mergeSavedProfileList(cleaned, session.user) : cleaned;
    } catch {
      return [];
    }
  });

  // Shared coordination refs across hooks
  const mountedRef = useRef(true);
  const dataVersionRef = useRef(0);
  const committedEpochRef = useRef(0);
  const syncHandlersRef = useRef({ syncThemePrefs: null, syncCurrencyPrefs: null });
  const onOpCommittedRef = useRef(null);
  const onOpCommittedExtraRef = useRef(null);
  const onPermanentErrorRef = useRef(null);
  const onSiblingSyncRef = useRef(null);
  const onStorageKeySyncRef = useRef(null);
  const onSettingsCurrencyChangeRef = useRef(null);
  const onAuthUserUpdatedRef = useRef(null);
  const onWalletsSyncedRef = useRef(null);
  const onDateRolloverRef = useRef(null);
  const onBeforeSignOutRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const outboxHook = useOutboxSync({
    userId,
    mountedRef,
    dataVersionRef,
    committedEpochRef,
    syncHandlersRef,
    onOpCommittedRef,
    onPermanentErrorRef,
    onSiblingSyncRef,
    onStorageKeySyncRef
  });

  const themeHook = useThemeSync({
    userId,
    mountedRef,
    outboxActiveOpIdRef: outboxHook.outboxActiveOpIdRef,
    mutateOutbox: outboxHook.mutateOutbox,
    broadcastSyncEvent: outboxHook.broadcastSyncEvent,
    scheduleOutboxDrain: outboxHook.scheduleOutboxDrain,
    syncHandlersRef
  });

  const onSettingsCurrencyChange = useCallback((normalized) => {
    onSettingsCurrencyChangeRef.current?.(normalized);
  }, []);

  const onAuthUserUpdated = useCallback((updatedUser) => {
    onAuthUserUpdatedRef.current?.(updatedUser);
  }, []);

  const currencyHook = useCurrencySync({
    userId,
    initialSettingsCurrency: cachedWorkspace?.settings?.currency || 'INR',
    mountedRef,
    outboxActiveOpIdRef: outboxHook.outboxActiveOpIdRef,
    mutateOutbox: outboxHook.mutateOutbox,
    broadcastSyncEvent: outboxHook.broadcastSyncEvent,
    scheduleOutboxDrain: outboxHook.scheduleOutboxDrain,
    syncHandlersRef,
    onSettingsCurrencyChange,
    onAuthUserUpdated
  });

  const dataHook = useWorkspaceData({
    session,
    userId,
    cachedWorkspace,
    outbox: outboxHook.outbox,
    mountedRef,
    dataVersionRef,
    committedEpochRef,
    outboxRef: outboxHook.outboxRef,
    flushingOutboxRef: outboxHook.flushingOutboxRef,
    broadcastSyncEvent: outboxHook.broadcastSyncEvent,
    withUserLedgerLock: outboxHook.withUserLedgerLock,
    scheduleOutboxDrain: outboxHook.scheduleOutboxDrain,
    flushOutbox: outboxHook.flushOutbox,
    homeCurrency: currencyHook.homeCurrency,
    walletCurrencies: currencyHook.walletCurrencies,
    reconcileRemoteCurrency: currencyHook.reconcileRemoteCurrency,
    reconcileRemoteTheme: themeHook.reconcileRemoteTheme,
    userSettingsHasThemePrefsRef: themeHook.userSettingsHasThemePrefsRef,
    setThemeSyncStatus: themeHook.setThemeSyncStatus,
    handleThemeStorageEvent: themeHook.handleThemeStorageEvent,
    handleCurrencyStorageEvent: currencyHook.handleCurrencyStorageEvent,
    flushPendingThemeTimer: themeHook.flushPendingThemeTimer,
    flushPendingCurrencyTimer: currencyHook.flushPendingCurrencyTimer,
    onSettingsCurrencyChangeRef,
    onAuthUserUpdatedRef,
    onWalletsSyncedRef,
    onOpCommittedRef,
    onOpCommittedExtraRef,
    onPermanentErrorRef,
    onSiblingSyncRef,
    onStorageKeySyncRef,
    onDateRolloverRef
  });

  // Navigation Dock, Privacy, Sound, Filter & Analytics Preferences
  const [activeTab, setActiveTab] = useState('pad');
  const activeTabRef = useRef('pad');
  const [tabDirection, setTabDirection] = useState('right');
  const [scrubProgress, setScrubProgress] = useState(null);
  const navBarRef = useRef(null);
  const navInnerRef = useRef(null);
  const navPointerDownRef = useRef(false);
  const navStartXRef = useRef(0);
  const navScrubbingRef = useRef(false);

  const [privacyMode, setPrivacyMode] = useState(true);
  const [soundEnabled, setSoundEnabledState] = useState(() => {
    try { return localStorage.getItem(SOUND_KEY) !== 'off'; } catch { return true; }
  });

  const [activityAccountFilter, setActivityAccountFilterRaw] = useState('all');
  const [activityTypeFilter, setActivityTypeFilterRaw] = useState('all');
  const [activitySplitOnly, setActivitySplitOnlyRaw] = useState(false);
  const [activityPersonFilter, setActivityPersonFilterRaw] = useState('all');
  const [activitySearch, setActivitySearchRaw] = useState('');
  const [activityLimit, setActivityLimit] = useState(ACTIVITY_PAGE_STEP);
  const [settingsSection, setSettingsSection] = useState('shortcut');
  const [analyticsRange, setAnalyticsRange] = useState('week');
  const [analyticsCurrency, setAnalyticsCurrency] = useState(null);
  const [customStartDate, setCustomStartDate] = useState(() => {
    const first = new Date();
    first.setDate(1);
    return formatLocalDate(first);
  });
  const [customEndDate, setCustomEndDate] = useState(() => getTodayDateString());
  const [selectedBarIdx, setSelectedBarIdx] = useState(null);
  const [selectedDonutCatId, setSelectedDonutCatId] = useState(null);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    setSoundEnabled(soundEnabled);
    if (!soundEnabled || typeof window === 'undefined') return undefined;
    const warmUp = () => unlockAudio();
    window.addEventListener('pointerdown', warmUp, { passive: true, once: true });
    window.addEventListener('keydown', warmUp, { passive: true, once: true });
    return () => {
      window.removeEventListener('pointerdown', warmUp);
      window.removeEventListener('keydown', warmUp);
    };
  }, [soundEnabled]);

  useEffect(() => {
    const hideBalances = () => {
      setPrivacyMode(true);
      try { localStorage.setItem(PRIVACY_KEY, 'on'); } catch {}
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') hideBalances();
    };
    const onWindowBlur = () => {
      // Avoid locking when native OS color picker opens inside Theme Studio
      if (activeTabRef.current !== 'themes') hideBalances();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', hideBalances);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', hideBalances);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, []);

  // Snap iOS Safari visual/layout viewport back to (0, 0) after software keyboard dismissal so fixed bars stay aligned.
  useEffect(() => {
    const snapViewport = () => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
    };
    const onFocusOut = () => setTimeout(snapViewport, 60);
    window.addEventListener('focusout', onFocusOut);
    window.visualViewport?.addEventListener('resize', snapViewport);
    return () => {
      window.removeEventListener('focusout', onFocusOut);
      window.visualViewport?.removeEventListener('resize', snapViewport);
    };
  }, []);

  const setActivityAccountFilter = useCallback((next) => {
    setActivityLimit(ACTIVITY_PAGE_STEP);
    setActivityAccountFilterRaw(next);
  }, []);

  const setActivityTypeFilter = useCallback((next) => {
    setActivityLimit(ACTIVITY_PAGE_STEP);
    setActivityTypeFilterRaw(next);
  }, []);

  const setActivitySplitOnly = useCallback((next) => {
    setActivityLimit(ACTIVITY_PAGE_STEP);
    setActivitySplitOnlyRaw(next);
  }, []);

  const setActivityPersonFilter = useCallback((next) => {
    setActivityLimit(ACTIVITY_PAGE_STEP);
    setActivityPersonFilterRaw(next);
  }, []);

  const setActivitySearch = useCallback((next) => {
    setActivityLimit(ACTIVITY_PAGE_STEP);
    setActivitySearchRaw(next);
  }, []);

  const loadMoreActivity = useCallback(() => {
    setActivityLimit((count) => count + ACTIVITY_PAGE_STEP);
  }, []);

  const actionHook = useTransactionActions({
    userId,
    cachedWorkspace,
    dataVersionRef,
    outboxActiveOpIdRef: outboxHook.outboxActiveOpIdRef,
    txHasToAmountColumnRef: dataHook.txHasToAmountColumnRef,
    mutateOutbox: outboxHook.mutateOutbox,
    enqueueOutboxOp: outboxHook.enqueueOutboxOp,
    scheduleOutboxDrain: outboxHook.scheduleOutboxDrain,
    flushOutbox: outboxHook.flushOutbox,
    broadcastSyncEvent: outboxHook.broadcastSyncEvent,
    accounts: dataHook.accounts,
    setAccounts: dataHook.setAccounts,
    categories: dataHook.categories,
    setCategories: dataHook.setCategories,
    transactions: dataHook.transactions,
    setTransactions: dataHook.setTransactions,
    settings: dataHook.settings,
    setSettings: dataHook.setSettings,
    homeCurrency: currencyHook.homeCurrency,
    setWalletCurrencies: currencyHook.setWalletCurrencies,
    currencySnapshotRef: currencyHook.currencySnapshotRef,
    fxRatesState: currencyHook.fxRatesState,
    scheduleCloudCurrencyPush: currencyHook.scheduleCloudCurrencyPush,
    analyticsRange,
    customStartDate,
    customEndDate,
    activityAccountFilter,
    setActivityAccountFilter,
    onOpCommittedExtraRef,
    onWalletsSyncedRef,
    onDateRolloverRef,
    onBeforeSignOutRef
  });

  const reminderHook = useReminderSync({
    session,
    userId,
    mountedRef,
    showToast: actionHook.showToast
  });

  useEffect(() => {
    onBeforeSignOutRef.current = reminderHook.cleanupDevicePushOnSignOut;
    return () => {
      onBeforeSignOutRef.current = null;
    };
  }, [reminderHook.cleanupDevicePushOnSignOut]);

  const { handleEntryTypeChange } = actionHook;
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return undefined;
    const onSwMessage = (event) => {
      if (event?.data?.type === 'TOLV_OPEN_QUICK_ADD') {
        setActiveTab('pad');
        handleEntryTypeChange('expense');
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
    };
  }, [handleEntryTypeChange]);

  const { setPreviewState, handleDeleteCustomTheme } = themeHook;
  const { flushOutbox } = outboxHook;
  const { fetchWorkspaceData } = dataHook;
  const {
    setPendingDeleteId,
    setAccountDraft,
    setCategoryDraft,
    setEditingTransaction,
    setStatementDraft,
    showToast,
    confirmOrRunDelete,
    openEditTransactionModal
  } = actionHook;

  // Navigation Handlers
  const selectTab = useCallback(
    (nextTabId) => {
      if (nextTabId === activeTab) return;
      if (
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement
      ) {
        document.activeElement.blur();
      }
      setPreviewState(null);
      playTabSwitch();
      if (activeTab === 'themes' && nextTabId === 'settings') {
        setTabDirection('left');
      } else {
        const effectiveCurrent = activeTab === 'themes' ? 'settings' : activeTab;
        const prevIdx = NAV_TABS.findIndex((t) => t.id === effectiveCurrent);
        const nextIdx = NAV_TABS.findIndex((t) => t.id === nextTabId);
        setTabDirection(nextIdx >= prevIdx ? 'right' : 'left');
      }
      setActiveTab(nextTabId);
    },
    [activeTab, setPreviewState]
  );

  const openThemesTab = useCallback(() => {
    if (activeTab === 'themes') return;
    if (
      document.activeElement instanceof HTMLInputElement ||
      document.activeElement instanceof HTMLTextAreaElement
    ) {
      document.activeElement.blur();
    }
    setPendingDeleteId(null);
    playTabSwitch();
    setTabDirection('right');
    setActiveTab('themes');
  }, [activeTab, setPendingDeleteId]);

  const resolveDockSlotIndex = useCallback((clientX) => {
    const trackEl = navInnerRef.current || navBarRef.current;
    if (!trackEl) return 0;
    const rect = trackEl.getBoundingClientRect();
    const slotWidth = Math.max(1, rect.width / 4);
    return Math.max(0, Math.min(3, (clientX - rect.left - slotWidth / 2) / slotWidth));
  }, []);

  const onDockPointerDown = useCallback((event) => {
    navPointerDownRef.current = true;
    navScrubbingRef.current = false;
    navStartXRef.current = event.clientX;
  }, []);

  const onDockPointerMove = useCallback(
    (event) => {
      if (!navPointerDownRef.current) return;
      if (!navScrubbingRef.current && Math.abs(event.clientX - navStartXRef.current) > 10) {
        navScrubbingRef.current = true;
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
      }
      if (!navScrubbingRef.current) return;

      const index = resolveDockSlotIndex(event.clientX);
      setScrubProgress(index);
      const nearest = Math.round(index);
      const targetTab = NAV_TABS[nearest]?.id;
      if (targetTab && targetTab !== activeTab) {
        setPreviewState(null);
        playTabSwitch();
        if (activeTab === 'themes' && targetTab === 'settings') {
          setTabDirection('left');
        } else {
          const effectiveCurrent = activeTab === 'themes' ? 'settings' : activeTab;
          const prevIdx = NAV_TABS.findIndex((t) => t.id === effectiveCurrent);
          setTabDirection(nearest >= prevIdx ? 'right' : 'left');
        }
        setActiveTab(targetTab);
      }
    },
    [activeTab, resolveDockSlotIndex, setPreviewState]
  );

  const onDockPointerEnd = useCallback(
    (event) => {
      if (!navPointerDownRef.current) return;
      navPointerDownRef.current = false;
      if (navScrubbingRef.current && event.type !== 'pointercancel') {
        const targetTab = NAV_TABS[Math.round(resolveDockSlotIndex(event.clientX))]?.id;
        if (targetTab) selectTab(targetTab);
      }
      navScrubbingRef.current = false;
      setScrubProgress(null);
    },
    [resolveDockSlotIndex, selectTab]
  );

  // Auth & UI Convenience Handlers
  const handleGoogleLogin = useCallback(
    async (loginHintEmail = '') => {
      playQuickChip();
      setLoginError('');
      setIsLoggingIn(true);
      try {
        const { error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: window.location.origin,
            queryParams: {
              access_type: 'offline',
              ...(loginHintEmail ? { login_hint: loginHintEmail } : { prompt: 'select_account' })
            }
          }
        });
        if (error) throw error;
      } catch {
        setIsLoggingIn(false);
        playError();
        setLoginError('Unable to initiate Google sign-in. Verify connectivity and retry.');
      }
    },
    [setLoginError, setIsLoggingIn]
  );

  const handleRemoveSavedProfile = useCallback((emailToRemove, event) => {
    event.stopPropagation();
    playDelete();
    setSavedProfiles((prev) => {
      const updated = prev.filter(
        (item) => item.email.toLowerCase() !== emailToRemove.toLowerCase()
      );
      try { localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(updated)); } catch {}
      return updated;
    });
  }, []);

  const togglePrivacyMode = useCallback(() => {
    playQuickChip();
    setPrivacyMode((prev) => {
      const next = !prev;
      try { localStorage.setItem(PRIVACY_KEY, next ? 'on' : 'off'); } catch {}
      return next;
    });
  }, []);

  const onToggleSound = useCallback((enabled) => {
    setSoundEnabled(enabled);
    setSoundEnabledState(enabled);
    if (enabled) playSuccess('save');
  }, []);

  const syncWorkspaceNow = useCallback(async () => {
    if (!navigator.onLine) {
      showToast('Offline · Reconnect to sync');
      return false;
    }
    flushOutbox({ ignoreBackoff: true, bypassUndoBuffer: true }).catch(() => {});
    const ok = await fetchWorkspaceData(userId, { force: true });
    if (ok) {
      playSuccess('save');
      showToast('Synchronized');
    }
    return ok;
  }, [userId, flushOutbox, fetchWorkspaceData, showToast]);

  const deleteCustomTheme = useCallback(
    (customId) =>
      confirmOrRunDelete(customId, async () => {
        handleDeleteCustomTheme(customId);
        playDelete();
        showToast('Custom theme deleted');
        return true;
      }),
    [confirmOrRunDelete, showToast, handleDeleteCustomTheme]
  );

  const closeAccountModal = useCallback(() => {
    setPendingDeleteId(null);
    setAccountDraft(null);
  }, [setPendingDeleteId, setAccountDraft]);

  const closeCategoryModal = useCallback(() => {
    setPendingDeleteId(null);
    setCategoryDraft(null);
  }, [setPendingDeleteId, setCategoryDraft]);

  const closeEditTransactionModal = useCallback(() => {
    setPendingDeleteId(null);
    setEditingTransaction(null);
  }, [setPendingDeleteId, setEditingTransaction]);

  const selectEditingTransaction = useCallback(
    (nextTx) => {
      openEditTransactionModal(nextTx);
    },
    [openEditTransactionModal]
  );

  const closeStatementModal = useCallback(() => {
    setStatementDraft(null);
  }, [setStatementDraft]);

  // Activity Filter & Analytics Derived Views
  const deferredSearch = useDeferredValue(activitySearch);
  const { accountById, resolveTxCategory, splitSummary } = actionHook;
  const { transactions } = dataHook;
  const { homeCurrency } = currencyHook;

  const matchingTransactions = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (
        activityAccountFilter !== 'all' &&
        tx.wallet_id !== activityAccountFilter &&
        tx.to_wallet_id !== activityAccountFilter
      ) {
        return false;
      }
      if (activityTypeFilter !== 'all' && tx.type !== activityTypeFilter) return false;
      if (activitySplitOnly) {
        const info = splitSummary.splitInfoById.get(tx.id);
        if (!info || info.pendingOwed <= 0) return false;
      }
      if (activityPersonFilter !== 'all') {
        const splitInfo = splitSummary.splitInfoById.get(tx.id);
        const splitPersonKey =
          splitInfo?.personKey ||
          (splitInfo?.splitWith ? splitInfo.splitWith.trim().toLowerCase() : '');
        const parentPerson = tx.split_parent_id
          ? splitSummary.parentPersonByTxId?.get(tx.split_parent_id)
          : null;
        const settlementPersonKey =
          typeof parentPerson === 'string'
            ? parentPerson.trim().toLowerCase()
            : parentPerson?.key ||
              (parentPerson?.name ? parentPerson.name.trim().toLowerCase() : '');
        if (
          splitPersonKey !== activityPersonFilter &&
          settlementPersonKey !== activityPersonFilter
        ) {
          return false;
        }
      }
      if (!query) return true;
      const source = accountById.get(tx.wallet_id);
      const dest = accountById.get(tx.to_wallet_id);
      const { category, cleanNote, splitWith } = resolveTxCategory(tx);
      return [cleanNote, splitWith, source?.name, dest?.name, category?.name, String(tx.amount || '')]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(query);
    });
  }, [
    transactions,
    activityAccountFilter,
    activityTypeFilter,
    activitySplitOnly,
    activityPersonFilter,
    deferredSearch,
    accountById,
    resolveTxCategory,
    splitSummary
  ]);

  const matchingSummary = useMemo(() => {
    const isAccountScoped = activityAccountFilter !== 'all';
    const byCurr = new Map();
    const ensureCurr = (code) => {
      if (!byCurr.has(code)) byCurr.set(code, { currency: code, inflow: 0, outflow: 0, net: 0 });
      return byCurr.get(code);
    };
    matchingTransactions.forEach((tx) => {
      const srcAcct = accountById.get(tx.wallet_id);
      const destAcct = accountById.get(tx.to_wallet_id);
      const code = normalizeCurrencyCode(tx.currency || srcAcct?.currency || homeCurrency, homeCurrency);
      const amt = Number(tx.amount) || 0;
      if (isAccountScoped) {
        if (tx.type === 'income') {
          if (tx.wallet_id === activityAccountFilter) {
            const entry = ensureCurr(code);
            entry.inflow = roundForCurrency(entry.inflow + amt, code);
          }
        } else if (tx.type === 'expense') {
          if (tx.wallet_id === activityAccountFilter) {
            const entry = ensureCurr(code);
            entry.outflow = roundForCurrency(entry.outflow + amt, code);
          }
        } else if (tx.type === 'transfer') {
          if (tx.wallet_id === activityAccountFilter) {
            const entry = ensureCurr(code);
            entry.outflow = roundForCurrency(entry.outflow + amt, code);
          }
          if (tx.to_wallet_id === activityAccountFilter) {
            const destCode = normalizeCurrencyCode(destAcct?.currency || code, code);
            const entry = ensureCurr(destCode);
            entry.inflow = roundForCurrency(entry.inflow + getTransferReceiveAmount(tx), destCode);
          }
        }
        return;
      }
      if (tx.type === 'income' && !isSettlementTx(tx)) {
        const entry = ensureCurr(code);
        entry.inflow = roundForCurrency(entry.inflow + amt, code);
      } else if (tx.type === 'expense') {
        const entry = ensureCurr(code);
        entry.outflow = roundForCurrency(
          entry.outflow + getPersonalExpenseAmount(tx, getCurrencyMeta(code).decimals),
          code
        );
      }
    });
    const byCurrency = Array.from(byCurr.values()).map((c) => ({
      ...c,
      net: roundForCurrency(c.inflow - c.outflow, c.currency)
    }));
    const first = byCurrency[0] || {
      currency: isAccountScoped
        ? normalizeCurrencyCode(accountById.get(activityAccountFilter)?.currency || homeCurrency, homeCurrency)
        : homeCurrency,
      inflow: 0,
      outflow: 0,
      net: 0
    };
    return {
      inflow: first.inflow,
      outflow: first.outflow,
      net: first.net,
      currency: first.currency,
      byCurrency,
      isAccountScoped,
      count: matchingTransactions.length
    };
  }, [matchingTransactions, accountById, activityAccountFilter, homeCurrency]);

  const groupedTransactions = useMemo(() => {
    const formatDayLabel = createDayGroupFormatter();
    const isAccountScoped = activityAccountFilter !== 'all';
    const scopedCurrency = isAccountScoped
      ? normalizeCurrencyCode(accountById.get(activityAccountFilter)?.currency || homeCurrency, homeCurrency)
      : homeCurrency;
    const groups = [];
    const byLabel = new Map();
    matchingTransactions.slice(0, activityLimit).forEach((tx) => {
      const label = formatDayLabel(tx.created_at);
      if (!byLabel.has(label)) {
        const entry = { label, items: [], fallbackCurrency: scopedCurrency, _netMap: new Map() };
        byLabel.set(label, entry);
        groups.push(entry);
      }
      const target = byLabel.get(label);
      target.items.push(tx);
      const srcAcct = accountById.get(tx.wallet_id);
      const destAcct = accountById.get(tx.to_wallet_id);
      const code = normalizeCurrencyCode(tx.currency || srcAcct?.currency || homeCurrency, homeCurrency);
      const amt = Number(tx.amount) || 0;
      if (tx.type === 'expense') {
        target._netMap.set(code, roundForCurrency((target._netMap.get(code) || 0) - amt, code));
      } else if (tx.type === 'income') {
        target._netMap.set(code, roundForCurrency((target._netMap.get(code) || 0) + amt, code));
      } else if (tx.type === 'transfer' && isAccountScoped) {
        if (tx.wallet_id === activityAccountFilter) {
          target._netMap.set(code, roundForCurrency((target._netMap.get(code) || 0) - amt, code));
        }
        if (tx.to_wallet_id === activityAccountFilter) {
          const destCode = normalizeCurrencyCode(destAcct?.currency || code, code);
          const recv = getTransferReceiveAmount(tx);
          target._netMap.set(destCode, roundForCurrency((target._netMap.get(destCode) || 0) + recv, destCode));
        }
      }
    });
    return groups.map(({ _netMap, ...rest }) => {
      const netByCurrency = Array.from(_netMap.entries()).map(([currency, net]) => ({ currency, net }));
      // Keep single-currency days exact and prevent mixed-currency raw sums in netSpend.
      const netSpend =
        netByCurrency.length === 0
          ? 0
          : netByCurrency.length === 1
          ? netByCurrency[0].net
          : _netMap.has(rest.fallbackCurrency)
          ? _netMap.get(rest.fallbackCurrency)
          : null;
      return {
        ...rest,
        netSpend,
        netByCurrency
      };
    });
  }, [matchingTransactions, activityLimit, activityAccountFilter, accountById, homeCurrency]);

  const navActiveTab = activeTab === 'themes' ? 'settings' : activeTab;
  const tabTransitionClass = tabDirection === 'right' ? 'animate-tab-right' : 'animate-tab-left';
  const hasOpenModal = Boolean(
    actionHook.accountDraft ||
      actionHook.categoryDraft ||
      actionHook.editingTransaction ||
      actionHook.statementDraft
  );

  const keypadStateValue = useMemo(
    () => ({
      entryType: actionHook.entryType,
      amountStr: actionHook.amountStr,
      transferReceiveAmount: actionHook.transferReceiveAmount,
      entryDate: actionHook.entryDate,
      todayDateStr: actionHook.todayDateStr,
      selectedAccountId: actionHook.selectedAccountId,
      destinationAccountId: actionHook.destinationAccountId,
      selectedCategoryId: actionHook.selectedCategoryId,
      note: actionHook.note,
      splitConfig: actionHook.splitConfig,
      isAmountAnimating: actionHook.isAmountAnimating,
      noteInputRef: actionHook.noteInputRef,
      selectedAccount: actionHook.selectedAccount,
      filteredCategories: actionHook.filteredCategories,
      recurringPresets: actionHook.recurringPresets,
      formattedDisplayAmount: actionHook.formattedDisplayAmount,
      amountFontSizeClass: actionHook.amountFontSizeClass
    }),
    [
      actionHook.entryType,
      actionHook.amountStr,
      actionHook.transferReceiveAmount,
      actionHook.entryDate,
      actionHook.todayDateStr,
      actionHook.selectedAccountId,
      actionHook.destinationAccountId,
      actionHook.selectedCategoryId,
      actionHook.note,
      actionHook.splitConfig,
      actionHook.isAmountAnimating,
      actionHook.noteInputRef,
      actionHook.selectedAccount,
      actionHook.filteredCategories,
      actionHook.recurringPresets,
      actionHook.formattedDisplayAmount,
      actionHook.amountFontSizeClass
    ]
  );

  const recentTransactions = useMemo(
    () => dataHook.transactions.slice(0, 12),
    [dataHook.transactions]
  );

  const ledgerStateValue = useMemo(
    () => ({
      // Currency
      homeCurrency: currencyHook.homeCurrency,
      walletCurrencies: currencyHook.walletCurrencies,
      fxRatesState: currencyHook.fxRatesState,
      fxRates: currencyHook.fxRatesState.rates,
      fxRatesUpdatedAt: currencyHook.fxRatesState.updatedAt,
      // Workspace Data
      settings: dataHook.settings,
      accounts: dataHook.accounts,
      categories: dataHook.categories,
      transactions: dataHook.transactions,
      recentTransactions,
      outbox: outboxHook.outbox,
      pendingSyncCount: outboxHook.outbox.length,
      // Derived Ledger Projections & Filters
      homeCurrencyMeta: actionHook.homeCurrencyMeta,
      currencySymbol: actionHook.currencySymbol,
      totalsByCurrency: actionHook.totalsByCurrency,
      hasMultiCurrencyBalances: actionHook.hasMultiCurrencyBalances,
      combinedHomeBalance: actionHook.combinedHomeBalance,
      primaryBalanceEntry: actionHook.primaryBalanceEntry,
      secondaryBalanceEntries: actionHook.secondaryBalanceEntries,
      shortcutEndpointUrl: actionHook.shortcutEndpointUrl,
      personalShortcutUrl: actionHook.personalShortcutUrl,
      activityAccountFilter,
      activityTypeFilter,
      activitySplitOnly,
      activityPersonFilter,
      activitySearch,
      activityLimit,
      visibleCount: Math.min(activityLimit, matchingTransactions.length),
      totalMatchedCount: matchingTransactions.length,
      hasMoreActivity: matchingTransactions.length > activityLimit,
      matchingTransactions,
      matchingSummary,
      groupedTransactions,
      analyticsRange,
      analyticsCurrency,
      customStartDate,
      customEndDate,
      selectedBarIdx,
      selectedDonutCatId,
      splitSummary
    }),
    [
      currencyHook.homeCurrency,
      currencyHook.walletCurrencies,
      currencyHook.fxRatesState,
      dataHook.settings,
      dataHook.accounts,
      dataHook.categories,
      dataHook.transactions,
      recentTransactions,
      outboxHook.outbox,
      actionHook.homeCurrencyMeta,
      actionHook.currencySymbol,
      actionHook.totalsByCurrency,
      actionHook.hasMultiCurrencyBalances,
      actionHook.combinedHomeBalance,
      actionHook.primaryBalanceEntry,
      actionHook.secondaryBalanceEntries,
      actionHook.shortcutEndpointUrl,
      actionHook.personalShortcutUrl,
      activityAccountFilter,
      activityTypeFilter,
      activitySplitOnly,
      activityPersonFilter,
      activitySearch,
      activityLimit,
      matchingTransactions,
      matchingSummary,
      groupedTransactions,
      analyticsRange,
      analyticsCurrency,
      customStartDate,
      customEndDate,
      selectedBarIdx,
      selectedDonutCatId,
      splitSummary
    ]
  );

  const uiStateValue = useMemo(
    () => ({
      session,
      userId,
      isAuthChecking,
      isLoggingIn,
      loginError,
      savedProfiles,
      // Theme
      theme: themeHook.theme,
      isDark: themeHook.isDark,
      themePref: themeHook.themePref,
      themeMode: themeHook.themeMode,
      surfaceStyle: themeHook.surfaceStyle,
      themeSyncStatus: themeHook.themeSyncStatus,
      systemPrefersDark: themeHook.systemPrefersDark,
      customThemes: themeHook.customThemes,
      previewState: themeHook.previewState,
      // Navigation, Connectivity & UI Preferences
      activeTab,
      navActiveTab,
      tabDirection,
      tabTransitionClass,
      scrubProgress,
      privacyMode,
      soundEnabled,
      isSyncing: dataHook.isSyncing,
      dbError: dataHook.dbError,
      isOnline: dataHook.isOnline,
      settingsSection,
      // UI Modals & Toast
      toast: actionHook.toast,
      accountDraft: actionHook.accountDraft,
      categoryDraft: actionHook.categoryDraft,
      editingTransaction: actionHook.editingTransaction,
      statementDraft: actionHook.statementDraft,
      pendingDeleteId: actionHook.pendingDeleteId,
      hasOpenModal,
      copiedField: actionHook.copiedField,
      isRotatingToken: actionHook.isRotatingToken,
      pendingSignOutConfirm: actionHook.pendingSignOutConfirm,
      reminderState: reminderHook.reminderState
    }),
    [
      session,
      userId,
      isAuthChecking,
      isLoggingIn,
      loginError,
      savedProfiles,
      themeHook.theme,
      themeHook.isDark,
      themeHook.themePref,
      themeHook.themeMode,
      themeHook.surfaceStyle,
      themeHook.themeSyncStatus,
      themeHook.systemPrefersDark,
      themeHook.customThemes,
      themeHook.previewState,
      activeTab,
      navActiveTab,
      tabDirection,
      tabTransitionClass,
      scrubProgress,
      privacyMode,
      soundEnabled,
      dataHook.isSyncing,
      dataHook.dbError,
      dataHook.isOnline,
      settingsSection,
      actionHook.toast,
      actionHook.accountDraft,
      actionHook.categoryDraft,
      actionHook.editingTransaction,
      actionHook.statementDraft,
      actionHook.pendingDeleteId,
      hasOpenModal,
      actionHook.copiedField,
      actionHook.isRotatingToken,
      actionHook.pendingSignOutConfirm,
      reminderHook.reminderState
    ]
  );

  const actionsValue = useMemo(
    () => ({
      // Auth
      handleGoogleLogin,
      handleRemoveSavedProfile,
      handleSignOut: actionHook.handleSignOut,
      // Theme
      handleSetThemeMode: themeHook.handleSetThemeMode,
      handleSelectTheme: themeHook.handleSelectTheme,
      handleChangeSurfaceStyle: themeHook.handleChangeSurfaceStyle,
      handleSaveCustomTheme: themeHook.handleSaveCustomTheme,
      deleteCustomTheme,
      setPreviewState: themeHook.setPreviewState,
      // Currency
      handleChangeHomeCurrency: currencyHook.handleChangeHomeCurrency,
      // Navigation & Preferences
      selectTab,
      openThemesTab,
      setScrubProgress,
      onDockPointerDown,
      onDockPointerMove,
      onDockPointerEnd,
      navBarRef,
      navInnerRef,
      togglePrivacyMode,
      onToggleSound,
      // Sync
      flushOutbox: outboxHook.flushOutbox,
      fetchWorkspaceData: dataHook.fetchWorkspaceData,
      syncWorkspaceNow,
      // Keypad
      setEntryType: actionHook.handleEntryTypeChange,
      setEntryDate: actionHook.setEntryDate,
      setSelectedCategoryId: actionHook.setSelectedCategoryId,
      setTransferReceiveAmount: actionHook.setTransferReceiveAmount,
      setNote: actionHook.setNote,
      setSplitConfig: actionHook.setSplitConfig,
      setSelectedAccountId: actionHook.handleSelectKeypadAccount,
      setDestinationAccountId: actionHook.setDestinationAccountId,
      handleDigitPress: actionHook.handleDigitPress,
      handleQuickAddAmount: actionHook.handleQuickAddAmount,
      handleApplyPreset: actionHook.handleApplyPreset,
      handleSwapTransferAccounts: actionHook.handleSwapTransferAccounts,
      // Transactions & Splits
      submitTransaction: actionHook.submitTransaction,
      deleteTransaction: actionHook.deleteTransaction,
      openEditTransactionModal: actionHook.openEditTransactionModal,
      saveEditedTransaction: actionHook.saveEditedTransaction,
      clearSingleSplit: actionHook.clearSingleSplit,
      clearPersonSplits: actionHook.clearPersonSplits,
      recordSettlement: actionHook.recordSettlement,
      settlePersonSplits: actionHook.settlePersonSplits,
      // Accounts & Categories
      saveAccount: actionHook.saveAccount,
      deleteAccount: actionHook.deleteAccount,
      saveCategory: actionHook.saveCategory,
      deleteCategory: actionHook.deleteCategory,
      confirmOrRunDelete: actionHook.confirmOrRunDelete,
      // Activity Filters & Analytics Controls
      setActivityAccountFilter,
      setActivityTypeFilter,
      setActivitySplitOnly,
      setActivityPersonFilter,
      setActivitySearch,
      loadMoreActivity,
      setSettingsSection,
      setAnalyticsRange,
      setAnalyticsCurrency,
      setCustomStartDate,
      setCustomEndDate,
      setSelectedBarIdx,
      setSelectedDonutCatId,
      // Utilities & Modals
      resolveTxCategory,
      showToast: actionHook.showToast,
      copyToClipboard: actionHook.copyToClipboard,
      regenerateShortcutToken: actionHook.regenerateShortcutToken,
      installAppleShortcut: actionHook.installAppleShortcut,
      openStatementModal: actionHook.openStatementModal,
      closeStatementModal,
      openNewAccountModal: actionHook.openNewAccountModal,
      openEditAccountModal: actionHook.openEditAccountModal,
      closeAccountModal,
      openNewCategoryModal: actionHook.openNewCategoryModal,
      openEditCategoryModal: actionHook.openEditCategoryModal,
      closeCategoryModal,
      closeEditTransactionModal,
      selectEditingTransaction,
      setPendingDeleteId: actionHook.setPendingDeleteId,
      // Daily Reminders
      enableReminders: reminderHook.enableReminders,
      disableReminders: reminderHook.disableReminders,
      sendTestReminder: reminderHook.sendTestReminder
    }),
    [
      handleGoogleLogin,
      handleRemoveSavedProfile,
      deleteCustomTheme,
      themeHook.handleSetThemeMode,
      themeHook.handleSelectTheme,
      themeHook.handleChangeSurfaceStyle,
      themeHook.handleSaveCustomTheme,
      themeHook.setPreviewState,
      currencyHook.handleChangeHomeCurrency,
      selectTab,
      openThemesTab,
      onDockPointerDown,
      onDockPointerMove,
      onDockPointerEnd,
      togglePrivacyMode,
      onToggleSound,
      outboxHook.flushOutbox,
      dataHook.fetchWorkspaceData,
      syncWorkspaceNow,
      actionHook.handleSignOut,
      actionHook.handleEntryTypeChange,
      actionHook.setEntryDate,
      actionHook.setSelectedCategoryId,
      actionHook.setTransferReceiveAmount,
      actionHook.setNote,
      actionHook.setSplitConfig,
      actionHook.handleSelectKeypadAccount,
      actionHook.setDestinationAccountId,
      actionHook.handleDigitPress,
      actionHook.handleQuickAddAmount,
      actionHook.handleApplyPreset,
      actionHook.handleSwapTransferAccounts,
      actionHook.submitTransaction,
      actionHook.deleteTransaction,
      actionHook.openEditTransactionModal,
      actionHook.saveEditedTransaction,
      actionHook.clearSingleSplit,
      actionHook.clearPersonSplits,
      actionHook.recordSettlement,
      actionHook.settlePersonSplits,
      actionHook.saveAccount,
      actionHook.deleteAccount,
      actionHook.saveCategory,
      actionHook.deleteCategory,
      actionHook.confirmOrRunDelete,
      actionHook.showToast,
      actionHook.copyToClipboard,
      actionHook.regenerateShortcutToken,
      actionHook.installAppleShortcut,
      actionHook.openStatementModal,
      actionHook.openNewAccountModal,
      actionHook.openEditAccountModal,
      actionHook.openNewCategoryModal,
      actionHook.openEditCategoryModal,
      actionHook.setPendingDeleteId,
      setActivityAccountFilter,
      setActivityTypeFilter,
      setActivitySplitOnly,
      setActivityPersonFilter,
      setActivitySearch,
      loadMoreActivity,
      resolveTxCategory,
      closeStatementModal,
      closeAccountModal,
      closeCategoryModal,
      closeEditTransactionModal,
      selectEditingTransaction,
      reminderHook.enableReminders,
      reminderHook.disableReminders,
      reminderHook.sendTestReminder
    ]
  );

  return (
    <UiStateContext.Provider value={uiStateValue}>
      <LedgerStateContext.Provider value={ledgerStateValue}>
        <KeypadStateContext.Provider value={keypadStateValue}>
          <WorkspaceActionsContext.Provider value={actionsValue}>
            {children}
          </WorkspaceActionsContext.Provider>
        </KeypadStateContext.Provider>
      </LedgerStateContext.Provider>
    </UiStateContext.Provider>
  );
}
