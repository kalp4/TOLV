import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { isSupabaseConfigured, supabase, supabaseConfigError } from './supabaseClient';
import { NAV_TABS } from './constants';
import { formatCurrencyAmount } from './currencies';
import { getInitialSyncSession, hasOAuthParamsInUrl, resolvePeriodWindow } from './analytics';
import { clearFullWorkspaceIdb, clearHotCachedWorkspace, readHotCachedWorkspace } from './storage';
import { playQuickChip } from './sounds';
import { CurrencyBadge } from './components/AppIcon';
import { BrandLogo, NavIcon } from './components/Controls';
import { AuthScreen } from './components/AuthScreen';
import { KeypadTab } from './components/KeypadTab';
import { WorkspaceProvider } from './context/WorkspaceProvider';
import { useLedgerState, useUiState, useWorkspaceActions } from './hooks/useWorkspace';
import { isSafeToReloadForSw, registerSwReloadListener } from './hooks/workspaceHelpers';

const AccountsTab = lazy(() => import('./components/AccountsTab').then((m) => ({ default: m.AccountsTab })));
const InsightsTab = lazy(() => import('./components/InsightsTab').then((m) => ({ default: m.InsightsTab })));
const SettingsTab = lazy(() => import('./components/SettingsTab').then((m) => ({ default: m.SettingsTab })));
const ThemesTab = lazy(() => import('./components/ThemesTab').then((m) => ({ default: m.ThemesTab })));
const AccountModal = lazy(() => import('./components/Modals').then((m) => ({ default: m.AccountModal })));
const CategoryModal = lazy(() => import('./components/Modals').then((m) => ({ default: m.CategoryModal })));
const TransactionModal = lazy(() => import('./components/Modals').then((m) => ({ default: m.TransactionModal })));
const StatementModal = lazy(() => import('./components/StatementModal').then((m) => ({ default: m.StatementModal })));

const SW_UPDATE_COOLDOWN_MS = 15000;
let lastSwUpdateCheckAt = 0;

function checkForServiceWorkerUpdate() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
  if (!navigator.onLine) return;

  const nowMs = Date.now();
  if (nowMs - lastSwUpdateCheckAt < SW_UPDATE_COOLDOWN_MS) return;
  lastSwUpdateCheckAt = nowMs;

  navigator.serviceWorker
    .getRegistration()
    .then((registration) => registration?.update())
    .catch(() => {});
}

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: String(error?.message || error || 'Unexpected application error')
    };
  }

  componentDidCatch(error, errorInfo) {
    console.error('Tolv Render Error:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-full w-full bg-[var(--v-canvas)] text-[var(--v-text-secondary)] flex flex-col items-center justify-center p-6 max-w-md mx-auto text-center space-y-4 overflow-hidden">
          <p className="text-base font-display font-bold text-[var(--v-text-primary)]">Application Error</p>
          <p className="text-xs text-[var(--v-expense-text)] bg-[var(--v-surface)] border border-[var(--v-border)] p-3 rounded-2xl font-mono break-all shadow-sm">
            {this.state.errorMessage}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-5 py-2.5 rounded-full bg-[var(--v-accent)] text-[var(--v-on-accent)] border border-[var(--v-border)] shadow-sm text-xs font-bold tactile-press"
          >
            Reload Application
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function WorkspaceShell() {
  const uiState = useUiState();
  const ledgerState = useLedgerState();
  const actions = useWorkspaceActions();

  const {
    session,
    userId,
    isAuthChecking,
    isLoggingIn,
    loginError,
    savedProfiles,
    theme,
    isDark,
    activeTab,
    navActiveTab,
    scrubProgress,
    privacyMode,
    isSyncing,
    dbError,
    isOnline,
    toast,
    accountDraft,
    categoryDraft,
    editingTransaction,
    statementDraft
  } = uiState;

  const {
    accounts,
    matchingTransactions,
    analyticsRange,
    customStartDate,
    customEndDate,
    outbox,
    homeCurrencyMeta,
    hasMultiCurrencyBalances,
    combinedHomeBalance,
    primaryBalanceEntry,
    secondaryBalanceEntries
  } = ledgerState;

  if ((isAuthChecking && !session) || (isLoggingIn && !session)) {
    return (
      <div className={`h-full w-full ${theme.bg} ${theme.appFrame} lg:border-x-0 lg:shadow-none flex flex-col items-center justify-center gap-4 p-6 max-w-md md:max-w-4xl lg:max-w-none mx-auto overflow-hidden`}>
        <BrandLogo className="w-20 h-20 animate-bounce" />
        <div className={`w-6 h-6 rounded-full border-[3px] border-t-transparent animate-spin ${theme.spinnerBorder}`} />
      </div>
    );
  }

  if (!session) {
    return (
      <AuthScreen
        theme={theme}
        loginError={loginError}
        savedAccounts={savedProfiles}
        onGoogleLogin={actions.handleGoogleLogin}
        onRemoveSavedAccount={actions.handleRemoveSavedProfile}
      />
    );
  }

  const activeTabIndex = Math.max(0, NAV_TABS.findIndex((t) => t.id === navActiveTab));
  const visualLensIndex = scrubProgress !== null ? scrubProgress : activeTabIndex;

  const formattedTotalBalance = hasMultiCurrencyBalances
    ? privacyMode
      ? `≈ ${homeCurrencyMeta.symbol}•••••`
      : `≈ ${formatCurrencyAmount(combinedHomeBalance, homeCurrencyMeta.code, {
          minimumFractionDigits: homeCurrencyMeta.decimals
        })}`
    : privacyMode
    ? `${primaryBalanceEntry.symbol}•••••`
    : formatCurrencyAmount(primaryBalanceEntry.amount, primaryBalanceEntry.code, {
        minimumFractionDigits: primaryBalanceEntry.decimals
      });

  const renderSecondaryCurrencyStrip = (extraClass = '') =>
    secondaryBalanceEntries.length > 0 && (
      <div className={`flex flex-wrap items-center gap-1 ${extraClass}`}>
        {secondaryBalanceEntries.map((entry) => (
          <span
            key={entry.code}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-display font-bold tabular-nums ${theme.well} ${theme.textSecondary}`}
          >
            <CurrencyBadge code={entry.code} variant="code" size="xs" theme={theme} />
            <span>
              {privacyMode
                ? `${entry.symbol}••••`
                : formatCurrencyAmount(entry.amount, entry.code, { minimumFractionDigits: entry.decimals })}
            </span>
          </span>
        ))}
      </div>
    );

  const syncStatusNode = !isOnline ? (
    <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold border flex items-center gap-1 ${theme.transferBadge} ${theme.badgeBorder}`}>
      <span className="w-1.5 h-1.5 rounded-full bg-current" />
      Offline{outbox.length > 0 ? ` · ${outbox.length}` : ''}
    </span>
  ) : outbox.length > 0 ? (
    <button
      type="button"
      onClick={() => {
        actions.flushOutbox({ ignoreBackoff: true, bypassUndoBuffer: true }).catch(() => {});
        actions.fetchWorkspaceData(userId, { force: true });
      }}
      className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold border flex items-center gap-1 ${theme.infoBadge} ${theme.badgeBorder}`}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-current animate-ping" />
      {isSyncing ? 'Syncing' : 'Pending'} {outbox.length}
    </button>
  ) : (
    <span
      role="status"
      aria-label={isSyncing ? 'Syncing with cloud' : 'Connected and synced'}
      title={isSyncing ? 'Syncing with cloud' : 'Connected and synced'}
      className={`w-2.5 h-2.5 rounded-full border transition-colors duration-300 ${theme.badgeBorder} ${
        isSyncing ? `${theme.transferBar} animate-pulse` : theme.incomeBar
      }`}
    />
  );

  const renderPrivacyToggle = () => (
    <button
      type="button"
      onClick={actions.togglePrivacyMode}
      aria-label={privacyMode ? 'Show balances' : 'Hide balances'}
      aria-pressed={privacyMode}
      title={privacyMode ? 'Show balances' : 'Hide balances'}
      className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 tactile-press ${theme.pillIdle}`}
    >
      {privacyMode ? (
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 0 0 1.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.451 10.451 0 0 1 12 4.5c4.756 0 8.773 3.162 10.065 7.498a10.522 10.522 0 0 1-4.293 5.774M6.228 6.228 3 3m3.228 3.228 3.65 3.65m7.894 7.894L21 21m-3.228-3.228-3.65-3.65m0 0a3 3 0 1 0-4.243-4.243m4.242 4.242L9.88 9.88" />
        </svg>
      ) : (
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178Z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
        </svg>
      )}
    </button>
  );

  const analyticsWindowLabel =
    activeTab === 'analytics'
      ? resolvePeriodWindow(analyticsRange, customStartDate, customEndDate)?.label || ''
      : '';

  const desktopTabMeta = {
    pad: { title: 'Keypad', subtitle: 'Type digits on your keyboard · Enter to save' },
    wallets: { title: 'Accounts', subtitle: `${accounts.length} wallets · ${matchingTransactions.length} entries` },
    analytics: { title: 'Insights', subtitle: analyticsWindowLabel },
    settings: { title: 'Settings', subtitle: 'Shortcut setup, categories & preferences' },
    themes: { title: 'Theme Studio', subtitle: 'Select curated palettes or design your own custom theme' }
  }[activeTab] || { title: 'Tolv', subtitle: '' };

  const tabLoadingFallback = (
    <div className="flex-1 flex items-center justify-center">
      <div className={`w-6 h-6 rounded-full border-[3px] border-t-transparent animate-spin ${theme.spinnerBorder}`} />
    </div>
  );

  return (
    <div
      className={`h-full w-full ${theme.bg} ${theme.appFrame} lg:border-x-0 lg:shadow-none app-safe-top flex flex-col max-w-md md:max-w-4xl md:px-3 lg:px-0 lg:max-w-none lg:flex-row mx-auto overflow-hidden overscroll-x-none relative select-none`}
    >
      {/* Desktop & iPad Landscape Left Sidebar Rail */}
      <aside
        aria-label="Workspace sidebar"
        className={`hidden lg:flex lg:flex-col lg:w-[244px] xl:w-[268px] shrink-0 border-r px-5 pt-4 gap-4 overflow-y-auto custom-scroll ${theme.divider} ${theme.bg}`}
        style={{ paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 20px)' }}
      >
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-3 min-w-0">
            <BrandLogo className="w-10 h-10" />
            <div className="min-w-0">
              <span className={`block text-xl font-display font-bold tracking-tight leading-none ${theme.textPrimary}`}>
                Tolv
              </span>
              <span className={`block text-[10.5px] font-semibold mt-0.5 ${theme.textMuted}`}>
                Multi-Wallet Ledger
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              playQuickChip();
              actions.handleSetThemeMode(isDark ? 'light' : 'dark');
            }}
            aria-label={`Switch ${theme.name} to ${isDark ? 'Light' : 'Dark'} mode`}
            title={`Switch ${theme.name} to ${isDark ? 'Light' : 'Dark'} mode`}
            className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 tactile-press ${theme.pillIdle}`}
          >
            {isDark ? <Sun className="w-4 h-4" aria-hidden="true" /> : <Moon className="w-4 h-4" aria-hidden="true" />}
          </button>
        </div>

        <div className={`p-3.5 rounded-3xl space-y-2.5 ${theme.card}`}>
          <div className="flex items-center justify-between gap-2">
            <span className={`text-[10.5px] font-display font-semibold uppercase tracking-[0.08em] ${theme.textMuted}`}>
              Total Balance
            </span>
            {syncStatusNode}
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className={`text-[24px] leading-tight font-display font-bold tracking-tight tabular-nums truncate ${theme.textPrimary}`}>
              {formattedTotalBalance}
            </span>
            {renderPrivacyToggle()}
          </div>
          {renderSecondaryCurrencyStrip()}
          <button
            type="button"
            onClick={actions.openNewAccountModal}
            aria-label="Add new account"
            className={`w-full py-2 rounded-full text-xs font-display font-semibold tactile-press ${theme.pillActive}`}
          >
            + New Account
          </button>
        </div>

        <nav role="tablist" aria-label="Desktop navigation" aria-orientation="vertical" className="flex-1 space-y-1">
          {NAV_TABS.map((tab) => {
            const active = navActiveTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => actions.selectTab(tab.id)}
                className={`w-full px-3.5 py-2.5 rounded-2xl text-sm font-display flex items-center gap-3 transition-all tactile-press ${
                  active ? theme.pillActive : `${theme.textSecondary} border border-transparent ${theme.sidebarTabHover}`
                }`}
              >
                <NavIcon id={tab.id} active={active} isDark={isDark} lensColor={active ? theme.lensBgHex : ''} />
                <span className={active ? 'font-extrabold' : 'font-semibold'}>{tab.label}</span>
              </button>
            );
          })}
        </nav>

        <div className={`p-3 rounded-2xl flex items-center justify-between gap-2 ${theme.well}`}>
          <div className="min-w-0">
            <p className={`text-[10px] font-display font-bold uppercase tracking-wider ${theme.textMuted}`}>
              Signed In
            </p>
            <p className={`text-[11px] font-semibold truncate ${theme.textPrimary}`}>
              {session?.user?.email}
            </p>
          </div>
          <button
            type="button"
            disabled={isSyncing}
            onClick={actions.syncWorkspaceNow}
            className={`px-2.5 py-1 rounded-full text-[11px] font-display font-bold shrink-0 tactile-press ${theme.pillIdle}`}
          >
            {isSyncing ? '…' : 'Sync'}
          </button>
        </div>
      </aside>

      {/* Right Main Workspace */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden relative">
        {toast && (
          <div
            role="status"
            aria-live="polite"
            className={`fixed lg:absolute left-1/2 -translate-x-1/2 top-[calc(env(safe-area-inset-top,0px)+88px)] md:top-[calc(env(safe-area-inset-top,0px)+106px)] lg:top-3 z-[60] max-w-[calc(100vw-2rem)] px-4 py-2 rounded-full text-xs font-display font-bold flex items-center gap-3 animate-tab ${theme.toastBg}`}
          >
            <span className="min-w-0 flex-1 truncate">{toast.message}</span>
            {toast.onUndo && (
              <button
                type="button"
                onClick={toast.onUndo}
                className={`px-2.5 py-0.5 rounded-full font-bold text-[11px] shrink-0 tactile-press ${theme.toastUndoBtn}`}
              >
                Undo
              </button>
            )}
          </div>
        )}

        {dbError && (
          <div role="alert" className={`relative z-10 mx-5 lg:mx-7 xl:mx-9 mt-1 lg:mt-4 p-2.5 rounded-2xl text-xs font-bold flex items-center justify-between shrink-0 ${theme.warningBanner}`}>
            <span className="truncate">{dbError}</span>
            <button type="button" onClick={() => actions.fetchWorkspaceData(userId, { force: true })} className="ml-2 underline font-extrabold shrink-0">
              Retry
            </button>
          </div>
        )}

        {/* Mobile & iPad Portrait Header */}
        <header className={`relative z-20 px-5 pt-1 pb-2 flex items-center justify-between gap-2 shrink-0 lg:hidden ${theme.bg}`}>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className={`text-[10.5px] font-display font-semibold uppercase tracking-[0.08em] ${theme.textMuted}`}>
                Total Balance
              </span>
              {syncStatusNode}
            </div>

            <div className="flex items-center gap-2 min-w-0 mt-0.5">
              <span className={`text-[26px] sm:text-[30px] leading-tight font-display font-bold tracking-tight tabular-nums truncate ${theme.textPrimary}`}>
                {formattedTotalBalance}
              </span>
              {renderPrivacyToggle()}
            </div>
            {renderSecondaryCurrencyStrip('mt-0.5')}
          </div>

          <button
            type="button"
            onClick={actions.openNewAccountModal}
            aria-label="Add new account"
            className={`px-3.5 py-2 rounded-full text-xs font-display font-semibold shrink-0 tactile-press ${theme.pillActive}`}
          >
            + Account
          </button>
        </header>

        {/* Desktop & iPad Landscape Compact Workspace Header */}
        <header className="hidden lg:flex items-center justify-between gap-3 px-7 xl:px-9 pt-3.5 pb-3 shrink-0">
          <div className="min-w-0">
            <h1 className={`text-xl font-display font-bold tracking-tight leading-none ${theme.textPrimary}`}>
              {desktopTabMeta.title}
            </h1>
            <p className={`text-xs font-medium mt-1 ${theme.textMuted}`}>
              {desktopTabMeta.subtitle}
            </p>
          </div>
          {activeTab !== 'settings' && activeTab !== 'themes' && (
            <button
              type="button"
              onClick={actions.openNewAccountModal}
              className={`px-3.5 py-1.5 rounded-full text-xs font-display font-bold shrink-0 tactile-press ${theme.pillIdle}`}
            >
              + New Account
            </button>
          )}
        </header>

        <main className="relative z-10 flex-1 min-h-0 flex flex-col overflow-hidden overscroll-x-none px-5 lg:px-7 xl:px-9">
          {activeTab === 'pad' && <KeypadTab key="tab-pad" />}
          {activeTab === 'wallets' && (
            <Suspense fallback={tabLoadingFallback}>
              <AccountsTab key="tab-wallets" />
            </Suspense>
          )}
          {activeTab === 'analytics' && (
            <Suspense fallback={tabLoadingFallback}>
              <InsightsTab key="tab-analytics" />
            </Suspense>
          )}
          {activeTab === 'settings' && (
            <Suspense fallback={tabLoadingFallback}>
              <SettingsTab key="tab-settings" />
            </Suspense>
          )}
          {activeTab === 'themes' && (
            <Suspense fallback={tabLoadingFallback}>
              <ThemesTab key="tab-themes" />
            </Suspense>
          )}
        </main>
      </div>

      <Suspense fallback={null}>
        {accountDraft && <AccountModal key={accountDraft.account?.id || 'new-account'} />}
        {categoryDraft && (
          <CategoryModal key={categoryDraft.category?.id || `new-cat-${categoryDraft.defaultType || 'expense'}`} />
        )}
        {editingTransaction && <TransactionModal key={editingTransaction.id} />}
        {statementDraft && <StatementModal key="statement-modal" />}
      </Suspense>

      {/* Smooth bottom fade for content passing behind the floating dock */}
      <div
        aria-hidden="true"
        className={`lg:hidden pointer-events-none absolute inset-x-0 bottom-0 z-30 ${theme.dockScrim}`}
        style={{ height: 'calc(80px + var(--v-dock-bottom, 10px))' }}
      />

      {/* Prevent clicks/taps on scrolled items obscured behind or beneath the navigation dock */}
      <div
        aria-hidden="true"
        onClick={(e) => e.stopPropagation()}
        className="lg:hidden pointer-events-auto absolute inset-x-0 bottom-0 z-[35]"
        style={{ height: 'calc(64px + var(--v-dock-bottom, 10px))' }}
      />

      {/* Floating Bottom Navigation Dock */}
      <div
        className="lg:hidden absolute inset-x-0 z-40 flex justify-center pointer-events-none px-4"
        style={{ bottom: 'var(--v-dock-bottom, 10px)' }}
      >
        <nav
          ref={actions.navBarRef}
          role="tablist"
          aria-label="Primary navigation"
          onPointerDown={actions.onDockPointerDown}
          onPointerMove={actions.onDockPointerMove}
          onPointerUp={actions.onDockPointerEnd}
          onPointerCancel={actions.onDockPointerEnd}
          className={`pointer-events-auto relative flex items-stretch w-full max-w-[388px] h-[58px] p-[5px] rounded-full touch-none transition-transform duration-200 ease-out ${
            scrubProgress !== null ? 'scale-[1.02]' : 'scale-100'
          } ${theme.dockBar}`}
        >
          <div ref={actions.navInnerRef} className="relative grid grid-cols-4 items-center w-full h-full">
            <div
              aria-hidden="true"
              className={`absolute left-0 w-1/4 rounded-full pointer-events-none z-20 ${theme.dockLens}`}
              style={{
                top: 'var(--v-lens-top-offset, 1px)',
                bottom: 'var(--v-lens-bottom-offset, 2px)',
                transition:
                  scrubProgress !== null
                    ? 'transform 110ms cubic-bezier(0.34, 1.56, 0.64, 1)'
                    : 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)',
                transform: `translate3d(${visualLensIndex * 100}%, 0, 0) scale3d(${
                  scrubProgress !== null ? 1.04 : 1.0
                }, ${scrubProgress !== null ? 1.05 : 1.0}, 1)`
              }}
            />

            {NAV_TABS.map((tab, index) => {
              const active = navActiveTab === tab.id;
              const proximity = Math.max(0, 1 - Math.abs(visualLensIndex - index));
              const scale = 0.94 + proximity * 0.06 + (active && scrubProgress !== null ? 0.02 : 0);

              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={tab.label}
                  onClick={() => actions.selectTab(tab.id)}
                  className={`relative z-30 h-full flex flex-col items-center justify-center rounded-full transition-colors duration-200 ${
                    active ? theme.dockTextActive : theme.dockTextIdle
                  }`}
                  style={{ paddingBottom: 'var(--v-dock-content-pb, 2px)' }}
                >
                  <div
                    className="flex flex-col items-center justify-center gap-[2px]"
                    style={{
                      transition:
                        scrubProgress !== null
                          ? 'transform 110ms cubic-bezier(0.34, 1.56, 0.64, 1)'
                          : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
                      transform: `scale3d(${scale.toFixed(3)}, ${scale.toFixed(3)}, 1)`
                    }}
                  >
                    <NavIcon id={tab.id} active={active} isDark={isDark} lensColor={active ? theme.lensBgHex : ''} />
                    <span className={`text-[10.5px] font-display leading-none tracking-tight ${active ? 'font-extrabold' : 'font-medium'}`}>
                      {tab.label}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </div>
  );
}

function SessionGate() {
  const [session, setSession] = useState(() =>
    hasOAuthParamsInUrl() ? null : getInitialSyncSession(readHotCachedWorkspace())
  );
  const [isAuthChecking, setIsAuthChecking] = useState(!session);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [loginError, setLoginError] = useState('');
  const activeUidRef = useRef(session?.user?.id || null);

  useEffect(() => {
    activeUidRef.current = session?.user?.id || null;
  }, [session?.user?.id]);

  useEffect(() => {
    let isMounted = true;
    let resolvedViaEvent = false;
    let pendingOAuthCallback = hasOAuthParamsInUrl();

    const completeAuth = (nextSession) => {
      if (nextSession) pendingOAuthCallback = false;
      setSession(nextSession);
      setIsAuthChecking(false);
      setIsLoggingIn(false);
      setLoginError(!nextSession && pendingOAuthCallback ? 'Sign-in was interrupted. Please try again.' : '');
    };

    const { data } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!isMounted) return;
      if (nextSession || event === 'SIGNED_OUT') {
        resolvedViaEvent = true;
        if (event === 'SIGNED_OUT') {
          pendingOAuthCallback = false;
          clearHotCachedWorkspace();
          if (activeUidRef.current) clearFullWorkspaceIdb(activeUidRef.current);
        }
        completeAuth(nextSession);
      }
    });

    supabase.auth
      .getSession()
      .then(({ data: sessionData, error }) => {
        if (!isMounted || resolvedViaEvent) return;
        const isTransientAuthError =
          Boolean(error) &&
          (error.name === 'AuthRetryableFetchError' || error.status === 0 || error.status >= 500);
        if (!sessionData?.session && !pendingOAuthCallback && (!navigator.onLine || isTransientAuthError)) {
          setIsAuthChecking(false);
          return;
        }
        if (!sessionData?.session) {
          clearHotCachedWorkspace();
          if (activeUidRef.current) clearFullWorkspaceIdb(activeUidRef.current);
        }
        completeAuth(sessionData?.session || null);
      })
      .catch(() => {
        if (!isMounted || resolvedViaEvent) return;
        setIsAuthChecking(false);
        setIsLoggingIn(false);
        if (pendingOAuthCallback) setLoginError('Sign-in was interrupted. Please try again.');
      });

    let didSwReload = false;
    let swReloadPending = false;
    let swReloadTimer = null;
    let unregisterReloadListener = () => {};
    const hadSwController =
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator &&
      Boolean(navigator.serviceWorker.controller);

    const attemptSwReload = () => {
      if (!swReloadPending || didSwReload) return;
      if (isSafeToReloadForSw() || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
        didSwReload = true;
        swReloadPending = false;
        clearInterval(swReloadTimer);
        unregisterReloadListener();
        window.location.reload();
      }
    };

    const onControllerChange = () => {
      if (!hadSwController || didSwReload) return;
      swReloadPending = true;
      unregisterReloadListener = registerSwReloadListener(attemptSwReload);
      if (isSafeToReloadForSw()) {
        attemptSwReload();
        return;
      }
      clearInterval(swReloadTimer);
      swReloadTimer = setInterval(attemptSwReload, 1500);
    };

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    }

    const onResume = () => {
      if (document.visibilityState === 'visible') checkForServiceWorkerUpdate();
      else attemptSwReload();
    };
    const onPageShow = () => {
      setIsLoggingIn(false);
      checkForServiceWorkerUpdate();
    };

    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('pageshow', onPageShow);

    return () => {
      isMounted = false;
      clearInterval(swReloadTimer);
      unregisterReloadListener();
      data.subscription.unsubscribe();
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      }
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  return (
    <WorkspaceProvider
      key={session?.user?.id || 'signed-out'}
      session={session}
      isAuthChecking={isAuthChecking}
      isLoggingIn={isLoggingIn}
      setIsLoggingIn={setIsLoggingIn}
      loginError={loginError}
      setLoginError={setLoginError}
    >
      <WorkspaceShell />
    </WorkspaceProvider>
  );
}

function ConfigurationFallback({ message }) {
  return (
    <div className="h-full w-full bg-[var(--v-canvas)] text-[var(--v-text-secondary)] flex flex-col items-center justify-center p-6 max-w-md mx-auto text-center space-y-4 overflow-hidden">
      <p className="text-base font-display font-bold text-[var(--v-text-primary)]">Configuration Error</p>
      <p className="text-xs text-[var(--v-expense-text)] bg-[var(--v-surface)] border border-[var(--v-border)] p-3 rounded-2xl font-mono break-words shadow-sm">
        {message || 'Supabase environment variables are not configured.'}
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="px-5 py-2.5 rounded-full bg-[var(--v-accent)] text-[var(--v-on-accent)] border border-[var(--v-border)] shadow-sm text-xs font-bold tactile-press"
      >
        Reload Application
      </button>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      {!isSupabaseConfigured || !supabase ? (
        <ConfigurationFallback message={supabaseConfigError} />
      ) : (
        <SessionGate />
      )}
    </ErrorBoundary>
  );
}
