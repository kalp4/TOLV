import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import { SHARED_ICLOUD_SHORTCUT_URL } from '../constants';
import { readUserOutbox } from '../outbox';
import { findMatchingCategoryObj, parseNoteTags } from '../analytics';
import { playCopy, playDelete, playError, playModalOpen, playQuickChip, playSuccess } from '../sounds';
import { notifySwReloadReady, registerSwSafetyCheck } from './workspaceHelpers';
import { DEFAULT_SPLIT_CONFIG, useKeypadState } from './useKeypadState';
import { useSplitActions } from './useSplitActions';
import { useEntityCrud } from './useEntityCrud';

export { DEFAULT_SPLIT_CONFIG };

/**
 * Composes keypad input state, split/settlement actions, entity CRUD,
 * modal drafts, toasts, and settings utilities for WorkspaceProvider.
 */
export function useTransactionActions({
  userId,
  cachedWorkspace,
  dataVersionRef,
  outboxActiveOpIdRef,
  txHasToAmountColumnRef,
  mutateOutbox,
  enqueueOutboxOp,
  scheduleOutboxDrain,
  flushOutbox,
  broadcastSyncEvent,
  accounts,
  setAccounts,
  categories,
  setCategories,
  transactions,
  setTransactions,
  settings,
  setSettings,
  homeCurrency,
  setWalletCurrencies,
  currencySnapshotRef,
  fxRatesState,
  scheduleCloudCurrencyPush,
  analyticsRange,
  customStartDate,
  customEndDate,
  activityAccountFilter,
  setActivityAccountFilter,
  onOpCommittedExtraRef,
  onWalletsSyncedRef,
  onDateRolloverRef,
  onBeforeSignOutRef
}) {
  // Toast, Modal Drafts, Clipboard, Delete & Auth Action State
  const [toast, setToast] = useState(null);
  const [accountDraft, setAccountDraft] = useState(null);
  const [categoryDraft, setCategoryDraft] = useState(null);
  const [editingTransaction, setEditingTransaction] = useState(null);
  const [statementDraft, setStatementDraft] = useState(null);
  const [pendingDeleteId, setPendingDeleteId] = useState(null);
  const [copiedField, setCopiedField] = useState('');
  const [isRotatingToken, setIsRotatingToken] = useState(false);
  const [pendingSignOutConfirm, setPendingSignOutConfirm] = useState(false);

  const toastTimerRef = useRef(null);
  const deleteTimerRef = useRef(null);
  const copiedTimerRef = useRef(null);
  const signOutConfirmTimerRef = useRef(null);
  const hasOpenModalRef = useRef(false);

  useEffect(() => {
    hasOpenModalRef.current = Boolean(
      accountDraft || categoryDraft || editingTransaction || statementDraft || isRotatingToken
    );
    if (
      !accountDraft &&
      !categoryDraft &&
      !editingTransaction &&
      !statementDraft &&
      !isRotatingToken
    ) {
      notifySwReloadReady();
    }
  }, [accountDraft, categoryDraft, editingTransaction, statementDraft, isRotatingToken]);

  useEffect(() => {
    return () => {
      clearTimeout(toastTimerRef.current);
      clearTimeout(deleteTimerRef.current);
      clearTimeout(copiedTimerRef.current);
      clearTimeout(signOutConfirmTimerRef.current);
    };
  }, []);

  useEffect(() => {
    onOpCommittedExtraRef.current = (_nextOp, _remainingOps, { pendingTxIds }) => {
      setEditingTransaction((prev) =>
        prev && prev.pendingSync && !pendingTxIds.has(prev.id)
          ? { ...prev, pendingSync: false }
          : prev
      );
    };
  }, [onOpCommittedExtraRef]);

  const showToast = useCallback((message, onUndo = null, durationMs = 2200) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message: String(message), onUndo });
    toastTimerRef.current = setTimeout(() => setToast(null), onUndo ? 4000 : durationMs);
  }, []);

  const confirmOrRunDelete = useCallback(
    (targetId, operation) => {
      if (pendingDeleteId !== targetId) {
        playQuickChip();
        setPendingDeleteId(targetId);
        clearTimeout(deleteTimerRef.current);
        deleteTimerRef.current = setTimeout(() => {
          setPendingDeleteId((prev) => (prev === targetId ? null : prev));
        }, 3000);
        return undefined;
      }
      clearTimeout(deleteTimerRef.current);
      setPendingDeleteId(null);
      return Promise.resolve(operation()).catch((error) => {
        playError();
        showToast(error?.message || 'Unable to delete item. Please retry.');
        return false;
      });
    },
    [pendingDeleteId, showToast]
  );

  // Shared Entity Maps
  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const categoryById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const resolveTxCategory = useCallback(
    (tx) => {
      const { cleanNote, tagCategoryName, splitWith } = parseNoteTags(tx?.note);
      if (tagCategoryName) {
        const matched = findMatchingCategoryObj(tagCategoryName, categories, tx?.type);
        if (matched) return { category: matched, cleanNote, splitWith };
      }
      return { category: categoryById.get(tx?.category_id) || null, cleanNote, splitWith };
    },
    [categories, categoryById]
  );

  const keypad = useKeypadState({
    cachedWorkspace,
    accounts,
    categories,
    transactions,
    accountById,
    resolveTxCategory,
    homeCurrency,
    onWalletsSyncedRef,
    onDateRolloverRef
  });

  const splits = useSplitActions({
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
    showToast
  });

  const crud = useEntityCrud({
    userId,
    dataVersionRef,
    outboxActiveOpIdRef,
    txHasToAmountColumnRef,
    mutateOutbox,
    enqueueOutboxOp,
    scheduleOutboxDrain,
    broadcastSyncEvent,
    accounts,
    setAccounts,
    categories,
    setCategories,
    transactions,
    setTransactions,
    homeCurrency,
    setWalletCurrencies,
    currencySnapshotRef,
    fxRatesState,
    scheduleCloudCurrencyPush,
    accountById,
    splitSummary: splits.splitSummary,
    activityAccountFilter,
    setActivityAccountFilter,
    keypad,
    setToast,
    showToast,
    accountDraft,
    setAccountDraft,
    categoryDraft,
    setCategoryDraft,
    setEditingTransaction,
    setPendingDeleteId
  });

  useEffect(() => {
    return registerSwSafetyCheck(() => {
      if (
        hasOpenModalRef.current ||
        crud.isSubmittingTxRef.current ||
        outboxActiveOpIdRef.current !== null
      ) {
        return false;
      }
      const activeTag = typeof document !== 'undefined' ? document.activeElement?.tagName : '';
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') {
        return false;
      }
      return true;
    });
  }, [crud.isSubmittingTxRef, outboxActiveOpIdRef]);

  // Settings / Utility Actions & Modal Openers
  const regenerateShortcutToken = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      playError();
      showToast('Connect to the internet to rotate your Shortcut token.');
      return;
    }
    setIsRotatingToken(true);
    try {
      const token = Array.from(crypto.getRandomValues(new Uint8Array(16)))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
      const { error } = await supabase
        .from('user_settings')
        .update({ shortcut_token: token })
        .eq('user_id', userId)
        .select('user_id')
        .single();
      if (error) throw error;
      setSettings((prev) => ({ ...prev, shortcut_token: token }));
      playSuccess('save');
      showToast('Security token rotated');
    } catch (err) {
      playError();
      showToast(err?.message || 'Unable to rotate token. Please retry.');
    } finally {
      setIsRotatingToken(false);
    }
  }, [userId, setSettings, showToast]);

  const copyToClipboard = useCallback(
    async (text, fieldKey) => {
      try {
        await navigator.clipboard.writeText(text || '');
        playCopy();
        setCopiedField(fieldKey);
        showToast('Copied to clipboard');
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = setTimeout(() => setCopiedField(''), 2000);
      } catch {
        playError();
        showToast('Clipboard access blocked. Copy manually.');
      }
    },
    [showToast]
  );

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const shortcutEndpointUrl = origin ? `${origin}/api/shortcut` : '/api/shortcut';
  const personalShortcutUrl =
    settings?.shortcut_token && origin
      ? `${origin}/api/shortcut?token=${encodeURIComponent(settings.shortcut_token)}`
      : '';

  const installAppleShortcut = useCallback(
    ({ navigate = true } = {}) => {
      const targetCopyUrl = personalShortcutUrl || shortcutEndpointUrl;
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(targetCopyUrl)
          .then(() => {
            playCopy();
            showToast(
              personalShortcutUrl
                ? 'Personal URL copied · Opening Shortcuts'
                : 'Endpoint copied · Opening Shortcuts'
            );
          })
          .catch(() => {
            showToast('Opening Shortcuts · Copy URL above if needed');
          });
      } else {
        showToast('Opening Shortcuts · Copy URL above if needed');
      }
      if (navigate && typeof window !== 'undefined') {
        setTimeout(() => {
          window.location.href = SHARED_ICLOUD_SHORTCUT_URL;
        }, 150);
      }
    },
    [personalShortcutUrl, shortcutEndpointUrl, showToast]
  );

  const handleSignOut = useCallback(async () => {
    const currentOutbox = readUserOutbox(userId);
    if (currentOutbox.length > 0) {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        showToast(
          `Syncing ${currentOutbox.length} pending change${currentOutbox.length === 1 ? '' : 's'}…`
        );
        try {
          await flushOutbox({ ignoreBackoff: true, bypassUndoBuffer: true });
        } catch {}
      }
      const remaining = readUserOutbox(userId);
      if (remaining.length > 0 && !pendingSignOutConfirm) {
        playQuickChip();
        setPendingSignOutConfirm(true);
        clearTimeout(signOutConfirmTimerRef.current);
        signOutConfirmTimerRef.current = setTimeout(() => setPendingSignOutConfirm(false), 5000);
        showToast(
          `${remaining.length} change${remaining.length === 1 ? '' : 's'} not synced yet. Tap Sign Out again to leave anyway.`,
          null,
          4500
        );
        return;
      }
    }
    clearTimeout(signOutConfirmTimerRef.current);
    setPendingSignOutConfirm(false);
    playDelete();
    await onBeforeSignOutRef?.current?.();
    const { error } = await supabase.auth.signOut();
    if (error) showToast('Sign-out failed. Please retry when online.');
  }, [userId, flushOutbox, pendingSignOutConfirm, showToast, onBeforeSignOutRef]);

  const openStatementModal = useCallback(
    (opts = {}) => {
      if (accounts.length === 0) {
        playError();
        showToast('Add an account before generating a statement.');
        return;
      }
      playModalOpen();
      setStatementDraft({
        initialRange: opts.initialRange || analyticsRange || 'month',
        initialCustomStart: opts.initialCustomStart ?? customStartDate ?? '',
        initialCustomEnd: opts.initialCustomEnd ?? customEndDate ?? '',
        initialAccountIds:
          Array.isArray(opts.initialAccountIds) && opts.initialAccountIds.length > 0
            ? opts.initialAccountIds
            : null
      });
    },
    [accounts.length, analyticsRange, customStartDate, customEndDate, showToast]
  );

  const openNewAccountModal = useCallback(() => {
    playModalOpen();
    setPendingDeleteId(null);
    setAccountDraft({ mode: 'create' });
  }, []);

  const openEditAccountModal = useCallback((account) => {
    playModalOpen();
    setPendingDeleteId(null);
    setAccountDraft({ mode: 'edit', account });
  }, []);

  const openNewCategoryModal = useCallback((defaultType = 'expense') => {
    playModalOpen();
    setPendingDeleteId(null);
    setCategoryDraft({ mode: 'create', defaultType });
  }, []);

  const openEditCategoryModal = useCallback((category) => {
    playModalOpen();
    setPendingDeleteId(null);
    setCategoryDraft({ mode: 'edit', category });
  }, []);

  return {
    ...keypad,
    toast,
    showToast,
    accountDraft,
    setAccountDraft,
    categoryDraft,
    setCategoryDraft,
    editingTransaction,
    setEditingTransaction,
    statementDraft,
    setStatementDraft,
    pendingDeleteId,
    setPendingDeleteId,
    confirmOrRunDelete,
    copiedField,
    isRotatingToken,
    pendingSignOutConfirm,
    accountById,
    categoryById,
    resolveTxCategory,
    ...splits,
    ...crud,
    shortcutEndpointUrl,
    personalShortcutUrl,
    regenerateShortcutToken,
    copyToClipboard,
    installAppleShortcut,
    handleSignOut,
    openStatementModal,
    openNewAccountModal,
    openEditAccountModal,
    openNewCategoryModal,
    openEditCategoryModal
  };
}
