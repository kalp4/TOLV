import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCurrencyMeta, normalizeCurrencyCode, roundForCurrency } from '../currencies';
import { formatDisplayAmount, isSettlementTx } from '../analytics';
import { parseQuickLaunchParams, stripQuickLaunchParamsFromUrl } from '../androidShortcut';
import { playError, playKeyDelete, playKeyTap, playQuickChip } from '../sounds';
import { getTodayDateString } from './workspaceHelpers';

const MAX_QUICK_ADD_AMOUNT = 99999999.99;

export const DEFAULT_SPLIT_CONFIG = {
  enabled: false,
  mode: 'fraction',
  divisor: 2,
  isCustomN: false,
  customShare: '',
  splitWith: ''
};

/**
 * Manages high-frequency keypad input state, account/category selections,
 * recurring quick presets, and formatted amount projections.
 */
export function useKeypadState({
  cachedWorkspace,
  accounts,
  categories,
  transactions,
  accountById,
  resolveTxCategory,
  homeCurrency,
  onWalletsSyncedRef,
  onDateRolloverRef
}) {
  const [entryType, setEntryType] = useState('expense');
  const [amountStr, setAmountStr] = useState('0');
  const [transferReceiveAmount, setTransferReceiveAmount] = useState('');
  const [entryDate, setEntryDate] = useState(() => getTodayDateString());
  const [todayDateStr, setTodayDateStr] = useState(() => getTodayDateString());
  const [selectedAccountId, setSelectedAccountId] = useState(
    cachedWorkspace?.wallets?.[0]?.id || ''
  );
  const [destinationAccountId, setDestinationAccountId] = useState(
    cachedWorkspace?.wallets?.[1]?.id || ''
  );
  const [selectedCategoryId, setSelectedCategoryId] = useState(
    cachedWorkspace?.categories?.find((c) => c.type === 'expense')?.id || ''
  );
  const [note, setNote] = useState('');
  const [splitConfig, setSplitConfig] = useState(DEFAULT_SPLIT_CONFIG);
  const [isAmountAnimating, setIsAmountAnimating] = useState(false);

  const amountAnimTimerRef = useRef(null);
  const noteInputRef = useRef(null);
  const quickLaunchAppliedRef = useRef(false);

  useEffect(() => {
    if (quickLaunchAppliedRef.current || typeof window === 'undefined') return;
    quickLaunchAppliedRef.current = true;
    const launch = parseQuickLaunchParams(window.location?.search || '');
    if (!launch) return;
    if (launch.entryType) {
      setEntryType(launch.entryType);
    }
    if (launch.splitEnabled && (!launch.entryType || launch.entryType === 'expense')) {
      setSplitConfig({ ...DEFAULT_SPLIT_CONFIG, enabled: true });
    }
    if (launch.amountStr) {
      setAmountStr(launch.amountStr);
    }
    if (launch.note) {
      setNote(launch.note);
    }
    stripQuickLaunchParamsFromUrl();
  }, []);

  useEffect(() => {
    return () => {
      clearTimeout(amountAnimTimerRef.current);
    };
  }, []);

  useEffect(() => {
    onWalletsSyncedRef.current = (wallets) => {
      setSelectedAccountId((prev) =>
        prev && wallets.some((w) => w.id === prev) ? prev : wallets[0]?.id || ''
      );
      setDestinationAccountId((prev) =>
        prev && wallets.some((w) => w.id === prev)
          ? prev
          : wallets[1]?.id || wallets[0]?.id || ''
      );
    };

    onDateRolloverRef.current = (previousToday, currentToday) => {
      setTodayDateStr(currentToday);
      setEntryDate((prev) => (prev === previousToday ? currentToday : prev));
    };
  }, [onWalletsSyncedRef, onDateRolloverRef]);

  const effectiveDestinationAccountId = useMemo(() => {
    if (
      destinationAccountId &&
      destinationAccountId !== selectedAccountId &&
      accountById.has(destinationAccountId)
    ) {
      return destinationAccountId;
    }
    return accounts.find((a) => a.id !== selectedAccountId)?.id || '';
  }, [destinationAccountId, selectedAccountId, accounts, accountById]);

  const effectiveSelectedCategoryId = useMemo(() => {
    if (entryType === 'transfer') return '';
    if (categories.some((c) => c.id === selectedCategoryId && c.type === entryType)) {
      return selectedCategoryId;
    }
    return categories.find((c) => c.type === entryType)?.id || '';
  }, [categories, entryType, selectedCategoryId]);

  const selectedAccount = useMemo(
    () => accountById.get(selectedAccountId) || accounts[0] || null,
    [accountById, accounts, selectedAccountId]
  );

  const filteredCategories = useMemo(
    () => categories.filter((c) => c?.type === (entryType === 'income' ? 'income' : 'expense')),
    [categories, entryType]
  );

  const recurringPresets = useMemo(() => {
    if (entryType === 'transfer') return [];
    const frequencyMap = new Map();
    transactions.slice(0, 120).forEach((tx, index) => {
      if (tx.type !== entryType || isSettlementTx(tx)) return;
      const amount = Number(tx.amount) || 0;
      if (amount <= 0) return;
      const sourceAcct = accountById.get(tx.wallet_id);
      const currency = normalizeCurrencyCode(
        tx.currency || sourceAcct?.currency || homeCurrency,
        homeCurrency
      );
      const { category, cleanNote } = resolveTxCategory(tx);
      const label = cleanNote || category?.name || '';
      if (!label) return;

      const key = `${category?.id || 'none'}|${currency}|${label.toLowerCase()}|${amount}`;
      const recencyWeight = Math.max(0, 1 - index / 120);
      const existing = frequencyMap.get(key);
      if (existing) {
        existing.score += 1.4 + recencyWeight;
      } else {
        frequencyMap.set(key, {
          key,
          label,
          note: cleanNote || '',
          amount,
          currency,
          categoryId: category?.id || null,
          walletId: tx.wallet_id || null,
          icon: category?.icon || (entryType === 'income' ? 'banknote' : 'sparkles'),
          score: 1 + recencyWeight
        });
      }
    });
    return Array.from(frequencyMap.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);
  }, [transactions, entryType, accountById, homeCurrency, resolveTxCategory]);

  const activeKeypadCurrency = normalizeCurrencyCode(
    selectedAccount?.currency || homeCurrency,
    homeCurrency
  );
  const activeKeypadSymbolLen = getCurrencyMeta(activeKeypadCurrency).symbol.length;
  const formattedDisplayAmount = useMemo(
    () => formatDisplayAmount(amountStr, activeKeypadCurrency),
    [amountStr, activeKeypadCurrency]
  );
  const amountFontSizeClass = useMemo(() => {
    const length = formattedDisplayAmount.length + Math.max(0, activeKeypadSymbolLen - 1);
    return length > 14
      ? 'text-[22px]'
      : length > 11
      ? 'text-[26px]'
      : length > 9
      ? 'text-[30px]'
      : length > 7
      ? 'text-[34px]'
      : 'text-[42px]';
  }, [formattedDisplayAmount, activeKeypadSymbolLen]);

  const pulseAmountDisplay = useCallback(() => {
    setIsAmountAnimating(true);
    clearTimeout(amountAnimTimerRef.current);
    amountAnimTimerRef.current = setTimeout(() => setIsAmountAnimating(false), 120);
  }, []);

  const handleDigitPress = useCallback(
    (digit) => {
      if (noteInputRef.current && document.activeElement === noteInputRef.current) {
        noteInputRef.current.blur();
      }
      pulseAmountDisplay();

      const activeAccount = accountById.get(selectedAccountId) || accounts[0] || null;
      const activeCurr = normalizeCurrencyCode(activeAccount?.currency || homeCurrency, homeCurrency);
      const maxDecimals = getCurrencyMeta(activeCurr).decimals;

      if (digit === 'CLEAR') {
        playKeyDelete();
        setAmountStr('0');
        return;
      }
      if (digit === 'DEL') {
        playKeyDelete();
        setAmountStr((prev) => (prev.length > 1 ? prev.slice(0, -1) : '0'));
        return;
      }
      if (digit === '.') {
        if (maxDecimals === 0) {
          playError();
          return;
        }
        playKeyTap(digit);
        setAmountStr((prev) => (prev.includes('.') ? prev : `${prev}.`));
        return;
      }

      playKeyTap(digit);
      setAmountStr((prev) => {
        if (prev === '0') return digit;
        if (prev.includes('.') && prev.split('.')[1].length >= maxDecimals) return prev;
        if (prev.replace('.', '').length >= 8) return prev;
        return prev + digit;
      });
    },
    [accountById, accounts, selectedAccountId, homeCurrency, pulseAmountDisplay]
  );

  const handleQuickAddAmount = useCallback(
    (delta) => {
      if (noteInputRef.current && document.activeElement === noteInputRef.current) {
        noteInputRef.current.blur();
      }
      playQuickChip();
      pulseAmountDisplay();
      const activeAccount = accountById.get(selectedAccountId) || accounts[0] || null;
      const activeCurr = normalizeCurrencyCode(activeAccount?.currency || homeCurrency, homeCurrency);
      setAmountStr((prev) =>
        String(
          Math.min(
            MAX_QUICK_ADD_AMOUNT,
            Math.max(0, roundForCurrency((parseFloat(prev) || 0) + delta, activeCurr))
          )
        )
      );
    },
    [accountById, accounts, selectedAccountId, homeCurrency, pulseAmountDisplay]
  );

  const handleSelectKeypadAccount = useCallback(
    (nextId) => {
      setSelectedAccountId(nextId);
      const nextAcct = accountById.get(nextId);
      if (!nextAcct) return;
      const nextCurr = normalizeCurrencyCode(nextAcct.currency || homeCurrency, homeCurrency);
      const nextDecimals = getCurrencyMeta(nextCurr).decimals;
      setAmountStr((prev) => {
        if (!prev || prev === '0' || !prev.includes('.')) return prev;
        const frac = prev.split('.')[1] || '';
        if (frac.length <= nextDecimals) return prev;
        const rounded = roundForCurrency(parseFloat(prev) || 0, nextCurr);
        return String(rounded);
      });
    },
    [accountById, homeCurrency]
  );

  const handleApplyPreset = useCallback(
    (preset) => {
      if (!preset) return;
      playQuickChip();
      pulseAmountDisplay();
      setAmountStr(String(preset.amount));
      setNote(preset.note || '');
      if (preset.categoryId && categories.some((c) => c.id === preset.categoryId)) {
        setSelectedCategoryId(preset.categoryId);
      }
      if (preset.walletId && accounts.some((a) => a.id === preset.walletId)) {
        setSelectedAccountId(preset.walletId);
      }
    },
    [categories, accounts, pulseAmountDisplay]
  );

  const handleSwapTransferAccounts = useCallback(() => {
    if (
      !selectedAccountId ||
      !effectiveDestinationAccountId ||
      selectedAccountId === effectiveDestinationAccountId
    ) {
      return;
    }
    playQuickChip();
    const prevSource = selectedAccountId;
    handleSelectKeypadAccount(effectiveDestinationAccountId);
    setDestinationAccountId(prevSource);
    setTransferReceiveAmount('');
  }, [selectedAccountId, effectiveDestinationAccountId, handleSelectKeypadAccount]);

  const handleEntryTypeChange = useCallback((nextType) => {
    setEntryType(nextType);
    if (nextType !== 'expense') setSplitConfig(DEFAULT_SPLIT_CONFIG);
    if (nextType !== 'transfer') setTransferReceiveAmount('');
  }, []);

  const resetKeypadAfterSubmit = useCallback(() => {
    setAmountStr('0');
    setTransferReceiveAmount('');
    setNote('');
    setEntryDate(getTodayDateString());
    setSplitConfig(DEFAULT_SPLIT_CONFIG);
  }, []);

  return {
    entryType,
    amountStr,
    transferReceiveAmount,
    setTransferReceiveAmount,
    entryDate,
    setEntryDate,
    todayDateStr,
    selectedAccountId,
    setSelectedAccountId,
    destinationAccountId: effectiveDestinationAccountId,
    setDestinationAccountId,
    selectedCategoryId: effectiveSelectedCategoryId,
    setSelectedCategoryId,
    note,
    setNote,
    splitConfig,
    setSplitConfig,
    isAmountAnimating,
    noteInputRef,
    selectedAccount,
    filteredCategories,
    recurringPresets,
    formattedDisplayAmount,
    amountFontSizeClass,
    handleDigitPress,
    handleQuickAddAmount,
    handleSelectKeypadAccount,
    handleApplyPreset,
    handleSwapTransferAccounts,
    handleEntryTypeChange,
    resetKeypadAfterSubmit
  };
}
