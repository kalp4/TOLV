import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, BellOff, ChevronRight, Download, ExternalLink, RotateCw, Volume2, VolumeX, X } from 'lucide-react';
import { SHARED_ICLOUD_SHORTCUT_URL, getContrastInkColor } from '../constants';
import {
  HTTP_SHORTCUTS_PLAY_URL,
  detectShortcutPlatform,
  downloadHttpShortcutsConfig
} from '../androidShortcut';
import { supabase } from '../supabaseClient';
import { formatCurrencyAmount, getCurrencyMeta } from '../currencies';
import { computeCurrentMonthCatTotals, getCategoryAccentColor } from '../analytics';
import { playQuickChip } from '../sounds';
import { useLedgerState, useUiState, useWorkspaceActions } from '../hooks/useWorkspace';
import { AppIcon, CurrencyBadge } from './AppIcon';
import { CurrencyPicker, ProgressBar, SegmentedControl } from './Controls';

const THEME_OPTIONS = [
  { id: 'system', label: 'Auto' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' }
];

const SURFACE_STYLE_OPTIONS = [
  { id: 'tactile', label: 'Tactile' },
  { id: 'soft', label: 'Soft' }
];

const SOUND_OPTIONS = [
  {
    id: true,
    ariaLabel: 'Sound effects on',
    label: (
      <span className="inline-flex items-center gap-1">
        <Volume2 className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>On</span>
      </span>
    )
  },
  {
    id: false,
    ariaLabel: 'Sound effects muted',
    label: (
      <span className="inline-flex items-center gap-1">
        <VolumeX className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>Muted</span>
      </span>
    )
  }
];

const REMINDER_OPTIONS = [
  {
    id: true,
    ariaLabel: 'Daily expense reminder on',
    label: (
      <span className="inline-flex items-center gap-1">
        <Bell className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>On</span>
      </span>
    )
  },
  {
    id: false,
    ariaLabel: 'Daily expense reminder off',
    label: (
      <span className="inline-flex items-center gap-1">
        <BellOff className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>Off</span>
      </span>
    )
  }
];

const SETTINGS_SECTIONS = [
  { id: 'shortcut', label: 'Shortcut Setup' },
  { id: 'budgets', label: 'Categories' }
];

const SHORTCUT_PLATFORM_OPTIONS = [
  { id: 'ios', label: 'iOS' },
  { id: 'android', label: 'Android' }
];

export function SettingsTab(props = {}) {
  const wsUi = useUiState();
  const wsLedger = useLedgerState();
  const wsActions = useWorkspaceActions();

  const theme = props.theme ?? wsUi?.theme;
  const privacyMode = props.privacyMode ?? wsUi?.privacyMode ?? false;
  const tabTransitionClass = props.tabTransitionClass ?? wsUi?.tabTransitionClass;
  const themePref = props.themePref ?? wsUi?.themePref;
  const themeMode = props.themeMode ?? wsUi?.themeMode;
  const setThemeMode = props.setThemeMode ?? wsActions?.handleSetThemeMode;
  const surfaceStyle = props.surfaceStyle ?? wsUi?.surfaceStyle ?? 'tactile';
  const onChangeSurfaceStyle =
    props.onChangeSurfaceStyle ?? wsActions?.handleChangeSurfaceStyle ?? null;
  const onOpenThemesTab = props.onOpenThemesTab ?? wsActions?.openThemesTab;
  const homeCurrency = props.homeCurrency ?? wsLedger?.homeCurrency ?? 'INR';
  const onChangeHomeCurrency = props.onChangeHomeCurrency ?? wsActions?.handleChangeHomeCurrency ?? null;
  const quickCurrencyCodes =
    props.quickCurrencyCodes ?? wsLedger?.accounts?.map((a) => a.currency) ?? [];
  const soundEnabled = props.soundEnabled ?? wsUi?.soundEnabled;
  const onToggleSound = props.onToggleSound ?? wsActions?.onToggleSound;
  const reminderState = props.reminderState ?? wsUi?.reminderState ?? null;
  const onEnableReminders = props.onEnableReminders ?? wsActions?.enableReminders ?? null;
  const onDisableReminders = props.onDisableReminders ?? wsActions?.disableReminders ?? null;
  const onSendTestReminder = props.onSendTestReminder ?? wsActions?.sendTestReminder ?? null;
  const settingsSection = props.settingsSection ?? wsUi?.settingsSection;
  const setSettingsSection = props.setSettingsSection ?? wsActions?.setSettingsSection;
  const shortcutEndpointUrl = props.shortcutEndpointUrl ?? wsLedger?.shortcutEndpointUrl;
  const copyToClipboard = props.copyToClipboard ?? wsActions?.copyToClipboard;
  const copiedField = props.copiedField ?? wsUi?.copiedField;
  const onInstallShortcut = props.onInstallShortcut ?? wsActions?.installAppleShortcut;
  const settings = props.settings ?? wsLedger?.settings;
  const personalShortcutUrl =
    props.personalShortcutUrl ??
    wsLedger?.personalShortcutUrl ??
    (settings?.shortcut_token && shortcutEndpointUrl
      ? `${shortcutEndpointUrl.split('?')[0]}?token=${encodeURIComponent(settings.shortcut_token)}`
      : '');
  const onRegenerateToken = props.onRegenerateToken ?? wsActions?.regenerateShortcutToken;
  const isRotatingToken = props.isRotatingToken ?? wsUi?.isRotatingToken ?? false;
  const categories = props.categories ?? wsLedger?.categories;
  const ledgerTransactions = wsLedger?.transactions;
  const ledgerAccounts = wsLedger?.accounts;
  const resolveTxCategory = wsActions?.resolveTxCategory;
  const computedMonthSpendByCat = useMemo(() => {
    if (props.currentMonthSpendByCat) return props.currentMonthSpendByCat;
    return computeCurrentMonthCatTotals({
      transactions: ledgerTransactions,
      wallets: ledgerAccounts,
      resolveTxCategory,
      homeCurrency
    });
  }, [props.currentMonthSpendByCat, ledgerTransactions, ledgerAccounts, resolveTxCategory, homeCurrency]);
  const currentMonthSpendByCat = computedMonthSpendByCat;
  const onOpenNewCategory =
    props.onOpenNewCategory ?? (() => wsActions?.openNewCategoryModal('expense'));
  const onOpenEditCategory = props.onOpenEditCategory ?? wsActions?.openEditCategoryModal;
  const onDeleteCategory =
    props.onDeleteCategory ??
    ((id) => wsActions?.confirmOrRunDelete(id, () => wsActions?.deleteCategory(id)));
  const pendingDeleteId = props.pendingDeleteId ?? wsUi?.pendingDeleteId;
  const session = props.session ?? wsUi?.session;
  const isSyncing = props.isSyncing ?? wsUi?.isSyncing;
  const pendingSyncCount = props.pendingSyncCount ?? wsLedger?.pendingSyncCount ?? 0;
  const pendingSignOutConfirm =
    props.pendingSignOutConfirm ?? wsUi?.pendingSignOutConfirm ?? false;
  const onSync = props.onSync ?? wsActions?.syncWorkspaceNow;
  const onSignOut = props.onSignOut ?? wsActions?.handleSignOut;
  const [homeCurrencyExpanded, setHomeCurrencyExpanded] = useState(false);
  const [shortcutCheck, setShortcutCheck] = useState({ status: 'idle', message: '' });
  const [shortcutPlatform, setShortcutPlatform] = useState(() => detectShortcutPlatform());
  const [androidConfigDownloaded, setAndroidConfigDownloaded] = useState(false);
  const androidDownloadTimerRef = useRef(null);
  const homeCurrencyMeta = getCurrencyMeta(homeCurrency);

  useEffect(() => {
    return () => {
      clearTimeout(androidDownloadTimerRef.current);
    };
  }, []);

  const handleDownloadAndroidShortcut = () => {
    if (!shortcutEndpointUrl || !settings?.shortcut_token) return;
    playQuickChip();
    const ok = downloadHttpShortcutsConfig({
      endpointUrl: shortcutEndpointUrl,
      token: settings.shortcut_token
    });
    if (!ok) return;
    setAndroidConfigDownloaded(true);
    clearTimeout(androidDownloadTimerRef.current);
    androidDownloadTimerRef.current = setTimeout(() => {
      setAndroidConfigDownloaded(false);
    }, 3000);
  };

  const formatShortcutErrorHint = (detail, status, diagnostics = null) => {
    const rawDetail = String(detail || `HTTP ${status}`);
    if (diagnostics?.alternateKeyWorks) {
      return `Both SUPABASE_SERVICE_ROLE_KEY and SUPABASE_SECRET_KEY are set in Vercel. ${diagnostics.keySource} failed, while the other key works — delete ${diagnostics.keySource} in Vercel and redeploy.`;
    }
    if (diagnostics?.clientUrlWorksWithServerKey) {
      return 'SUPABASE_URL in Vercel points to a different project than VITE_SUPABASE_URL. Remove SUPABASE_URL (or match VITE_SUPABASE_URL) and redeploy.';
    }
    if (diagnostics?.keyKind === 'sb_publishable') {
      return `Vercel ${diagnostics.keySource} holds a publishable key (sb_publishable_...), not a secret key. Replace it with an sb_secret_... key and redeploy.`;
    }
    if (diagnostics?.keyKind === 'legacy_jwt' && diagnostics?.jwtRole === 'anon') {
      return `Vercel ${diagnostics.keySource} holds the legacy anon key instead of a secret/service_role key. Replace it with sb_secret_... and redeploy.`;
    }
    if (diagnostics?.keyKind === 'masked_or_truncated') {
      return `Vercel ${diagnostics.keySource} contains masked or ellipsis characters (• or ...). Copy the full key via Reveal/Copy in Supabase API Keys and redeploy.`;
    }
    if (/missing supabase environment configuration/i.test(rawDetail)) {
      return 'Add SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY) in Vercel Environment Variables and redeploy.';
    }
    if (/invalid api key/i.test(rawDetail)) {
      if (diagnostics) {
        const mismatchNote =
          diagnostics.urlMatchesClientUrl === false
            ? '; WARNING: SUPABASE_URL differs from VITE_SUPABASE_URL'
            : '';
        return `Supabase rejected Vercel's ${diagnostics.keySource} (${diagnostics.keyKind}, ${diagnostics.keyLength} chars${mismatchNote}). Copy an Active sb_secret_... key from this Supabase project into ${diagnostics.keySource} (Production) and redeploy.`;
      }
      return 'Supabase rejected the server key ("Invalid API key"). Re-copy the exact sb_secret_... key from the same Supabase project into Vercel and redeploy.';
    }
    if (status === 401) {
      return 'Token not matched on server — tap Regenerate Token below and re-copy your Personal URL.';
    }
    return `HTTP ${status}: ${rawDetail.slice(0, 140)}`;
  };

  const handleTestShortcutUrl = async () => {
    if (!personalShortcutUrl) return;
    playQuickChip();
    setShortcutCheck({ status: 'testing', message: 'Testing endpoint…' });
    try {
      let accessToken = session?.access_token || '';
      try {
        if (supabase?.auth?.getSession) {
          const { data } = await supabase.auth.getSession();
          if (data?.session?.access_token) {
            accessToken = data.session.access_token;
          }
        }
      } catch {}

      if (accessToken) {
        const diagUrl = new URL(personalShortcutUrl, window.location.origin);
        diagUrl.searchParams.set('diagnose', '1');
        const diagResponse = await fetch(diagUrl.toString(), {
          method: 'GET',
          cache: 'no-store',
          headers: { Authorization: `Bearer ${accessToken}` }
        });
        const diagParsed = await diagResponse.json().catch(() => null);
        if (diagParsed && diagParsed.diagnostics) {
          if (diagParsed.ok) {
            setShortcutCheck({
              status: 'ok',
              message: `Connected · ${diagParsed.walletCount ?? 0} wallets · ${diagParsed.categoryCount ?? 0} categories ready`
            });
            return;
          }
          setShortcutCheck({
            status: 'error',
            message: formatShortcutErrorHint(
              diagParsed.error,
              diagParsed.status || diagResponse.status,
              diagParsed.diagnostics
            )
          });
          return;
        }
      }

      const response = await fetch(personalShortcutUrl, { method: 'GET', cache: 'no-store' });
      const rawText = await response.text();
      let parsed = null;
      try { parsed = JSON.parse(rawText); } catch {}
      if (response.ok && Array.isArray(parsed?.types) && parsed.types.length > 0) {
        const walletCount = Array.isArray(parsed.wallets) ? parsed.wallets.length : 0;
        const catCount = Array.isArray(parsed.categories) ? parsed.categories.length : 0;
        setShortcutCheck({
          status: 'ok',
          message: `Connected · ${walletCount} wallets · ${catCount} categories ready`
        });
        return;
      }
      const detail = parsed?.error || rawText || `HTTP ${response.status}`;
      setShortcutCheck({
        status: 'error',
        message: formatShortcutErrorHint(detail, response.status, null)
      });
    } catch (err) {
      setShortcutCheck({ status: 'error', message: err?.message || 'Unable to reach /api/shortcut' });
    }
  };

  const renderAndroidStepHeader = (stepNumber, title) => (
    <div className="flex items-center gap-2">
      <span
        aria-hidden="true"
        className={`w-5 h-5 rounded-full text-[11px] font-display font-bold flex items-center justify-center shrink-0 border ${theme.accentBadge} ${theme.badgeBorder}`}
      >
        {stepNumber}
      </span>
      <p className={`text-[13px] font-display font-bold ${theme.textPrimary}`}>{title}</p>
    </div>
  );

  const renderConnectionTestRow = (leadingAction = null) => (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {leadingAction}
        <button
          type="button"
          disabled={shortcutCheck.status === 'testing' || !personalShortcutUrl}
          onClick={handleTestShortcutUrl}
          className={`px-3 py-1.5 rounded-full text-[11px] font-display font-bold shrink-0 tactile-press ${theme.pillIdle} ${
            !personalShortcutUrl ? 'opacity-60' : ''
          }`}
        >
          {shortcutCheck.status === 'testing' ? 'Testing…' : 'Test Connection'}
        </button>
      </div>
      {shortcutCheck.status !== 'idle' && (
        <span
          role="status"
          className={`text-[11px] font-semibold leading-snug min-w-0 break-words ${
            shortcutCheck.status === 'ok'
              ? `${theme.incomeText} text-right`
              : shortcutCheck.status === 'error'
              ? `${theme.expenseText} text-left w-full`
              : `${theme.textPrimary} text-right`
          }`}
        >
          {shortcutCheck.message}
        </span>
      )}
    </div>
  );

  const renderSessionCard = (visibilityClass) => (
    <div className={`p-3.5 rounded-3xl ${visibilityClass} items-center justify-between gap-2 ${theme.card}`}>
      <div className="min-w-0 flex-1">
        <p className={`text-[10.5px] font-display font-bold uppercase tracking-wider ${theme.textMuted}`}>
          Signed In As
        </p>
        <p className={`text-xs font-semibold truncate w-full ${theme.textPrimary}`}>
          {session?.user?.email}
        </p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled={isSyncing}
          onClick={onSync}
          className={`px-3 py-1.5 rounded-full text-xs font-display font-bold tactile-press ${theme.pillIdle}`}
        >
          {isSyncing ? 'Syncing…' : 'Sync'}
        </button>
        <button
          type="button"
          onClick={onSignOut}
          className={`px-3 py-1.5 rounded-full text-xs font-display font-bold tactile-press ${theme.dangerBtn}`}
        >
          {pendingSignOutConfirm && pendingSyncCount > 0
            ? `Sign Out (${pendingSyncCount} unsynced)`
            : 'Sign Out'}
        </button>
      </div>
    </div>
  );

  return (
    <div
      className={`flex-1 min-h-0 custom-scroll -mx-4 px-4 pt-1 -mt-1 lg:-mx-5 lg:px-5 pb-[calc(96px+var(--v-dock-bottom,10px))] lg:pb-6 ${tabTransitionClass}`}
    >
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:gap-5 xl:gap-6 lg:items-start">
        <div className="grid grid-cols-1 gap-3 lg:gap-4 lg:col-span-6 xl:col-span-5">
          <div className={`p-4 rounded-3xl space-y-2.5 ${theme.card}`}>
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="min-w-0 flex-1">
              <p className={`text-xs font-display font-bold ${theme.textPrimary}`}>Appearance</p>
              <p className={`text-[11px] font-medium truncate ${theme.textMuted}`}>
                {theme.displayName || theme.name || 'Select interface theme'}
              </p>
            </div>
            <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-display font-bold shrink-0 ${theme.well} ${theme.textSecondary}`}>
              {themePref !== 'default' ? 'Custom Pack' : 'Signature'}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <SegmentedControl
              theme={theme}
              variant="compact"
              soundMode="chip"
              options={THEME_OPTIONS}
              value={themeMode}
              onChange={setThemeMode}
            />
            <button
              type="button"
              onClick={onOpenThemesTab}
              aria-label="Open Theme Studio"
              title={`Theme Studio · ${theme.name || 'More themes & custom builder'}`}
              className={`px-3 py-1.5 rounded-full text-[11px] font-display font-bold flex items-center gap-1.5 shrink-0 tactile-press ${theme.pillActive}`}
            >
              <span className="flex items-center -space-x-1 shrink-0" aria-hidden="true">
                <span
                  className="w-2.5 h-2.5 rounded-full border"
                  style={{ backgroundColor: theme.canvasHex, borderColor: theme.lensInkHex }}
                />
                <span
                  className="w-2.5 h-2.5 rounded-full border"
                  style={{ backgroundColor: theme.surfaceHex, borderColor: theme.lensInkHex }}
                />
                <span
                  className="w-2.5 h-2.5 rounded-full border"
                  style={{ backgroundColor: theme.accentHex, borderColor: theme.lensInkHex }}
                />
              </span>
              <span>Themes</span>
              <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-75" aria-hidden="true" />
            </button>
          </div>
        </div>

        {onChangeSurfaceStyle && (
          <div className={`pt-2.5 border-t border-dashed flex items-center justify-between gap-2 ${theme.divider}`}>
            <div className="min-w-0">
              <p className={`text-xs font-display font-bold ${theme.textPrimary}`}>Surface Style</p>
              <p className={`text-[11px] font-medium truncate ${theme.textMuted}`}>
                3D tactile depth or soft minimal elevation
              </p>
            </div>
            <SegmentedControl
              theme={theme}
              variant="compact"
              soundMode="chip"
              ariaLabel="Surface style"
              options={SURFACE_STYLE_OPTIONS}
              value={surfaceStyle === 'soft' ? 'soft' : 'tactile'}
              onChange={onChangeSurfaceStyle}
            />
          </div>
        )}

        <div className={`pt-2.5 border-t border-dashed flex items-center justify-between gap-2 ${theme.divider}`}>
          <div className="min-w-0">
            <p className={`text-xs font-display font-bold ${theme.textPrimary}`}>Sound Effects</p>
            <p className={`text-[11px] font-medium truncate ${theme.textMuted}`}>Tactile keypad &amp; feedback audio</p>
          </div>
          <SegmentedControl
            theme={theme}
            variant="compact"
            soundMode="none"
            options={SOUND_OPTIONS}
            value={soundEnabled}
            onChange={onToggleSound}
          />
        </div>

        {reminderState && (onEnableReminders || onDisableReminders) && (
          <div className={`pt-2.5 border-t border-dashed space-y-2 ${theme.divider}`}>
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className={`text-xs font-display font-bold ${theme.textPrimary}`}>Daily Reminder</p>
                <p className={`text-[11px] font-medium leading-snug ${theme.textMuted}`}>
                  ~9:30 PM local · skips if logged after 8 PM
                </p>
              </div>
              <SegmentedControl
                theme={theme}
                variant="compact"
                soundMode="chip"
                ariaLabel="Daily expense reminder"
                options={REMINDER_OPTIONS}
                value={Boolean(reminderState.enabled)}
                onChange={(nextEnabled) => {
                  if (reminderState.busy) return;
                  if (nextEnabled) {
                    onEnableReminders?.();
                  } else {
                    onDisableReminders?.();
                  }
                }}
              />
            </div>

            {reminderState.enabled && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-display font-semibold truncate max-w-full ${theme.well} ${theme.textSecondary}`}>
                  {reminderState.busy ? 'Updating…' : reminderState.timezone || reminderState.localTimezone}
                </span>
                {reminderState.deviceSubscribed ? (
                  onSendTestReminder && (
                    <button
                      type="button"
                      disabled={reminderState.testing || reminderState.busy}
                      onClick={() => {
                        playQuickChip();
                        onSendTestReminder();
                      }}
                      className={`px-2.5 py-1 rounded-full text-[10.5px] font-display font-bold shrink-0 tactile-press ${theme.pillIdle} ${
                        reminderState.testing || reminderState.busy ? 'opacity-60' : ''
                      }`}
                    >
                      {reminderState.testing ? 'Sending…' : 'Send Test'}
                    </button>
                  )
                ) : (
                  reminderState.supported &&
                  reminderState.configured &&
                  onEnableReminders && (
                    <button
                      type="button"
                      disabled={reminderState.busy}
                      onClick={() => {
                        playQuickChip();
                        onEnableReminders();
                      }}
                      className={`px-2.5 py-1 rounded-full text-[10.5px] font-display font-bold shrink-0 tactile-press ${theme.pillActive} ${
                        reminderState.busy ? 'opacity-60' : ''
                      }`}
                    >
                      {reminderState.busy ? 'Enabling…' : 'Enable on this device'}
                    </button>
                  )
                )}
              </div>
            )}

            {reminderState.error ? (
              <p role="status" className={`text-[11px] font-semibold leading-snug ${theme.expenseText}`}>
                {reminderState.error}
              </p>
            ) : !reminderState.loading && reminderState.loaded && !reminderState.schemaReady ? (
              <p className={`text-[11px] font-medium leading-snug ${theme.textMuted}`}>
                Run Supabase migration 011 to enable daily reminders.
              </p>
            ) : !reminderState.loading && reminderState.loaded && !reminderState.configured ? (
              <p className={`text-[11px] font-medium leading-snug ${theme.textMuted}`}>
                Server push setup pending (add VAPID keys and service role key).
              </p>
            ) : reminderState.iosNeedsInstall ? (
              <p className={`text-[11px] font-medium leading-snug ${theme.textMuted}`}>
                Install Tolv to your Home Screen (Share → Add to Home Screen) to enable iOS push reminders.
              </p>
            ) : !reminderState.supported ? (
              <p className={`text-[11px] font-medium leading-snug ${theme.textMuted}`}>
                Push reminders are not supported in this browser.
              </p>
            ) : reminderState.permission === 'denied' ? (
              <p className={`text-[11px] font-medium leading-snug ${theme.expenseText}`}>
                Notifications are blocked — allow them in browser or device settings.
              </p>
            ) : null}
          </div>
        )}

        {onChangeHomeCurrency && (
          <div className={`pt-2.5 border-t border-dashed space-y-2 ${theme.divider}`}>
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className={`text-xs font-display font-bold ${theme.textPrimary}`}>Home Currency</p>
                <p className={`text-[11px] font-medium truncate ${theme.textMuted}`}>
                  Used for combined balance, Insights &amp; new wallets
                </p>
              </div>
              <button
                type="button"
                aria-expanded={homeCurrencyExpanded}
                onClick={() => {
                  playQuickChip();
                  setHomeCurrencyExpanded((prev) => !prev);
                }}
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-display font-bold inline-flex items-center gap-1.5 shrink-0 tactile-press ${theme.well} ${theme.textAccent}`}
              >
                <CurrencyBadge
                  code={homeCurrencyMeta.code}
                  symbol={homeCurrencyMeta.symbol}
                  variant="symbol"
                  size="xs"
                  theme={theme}
                />
                <span>{homeCurrencyMeta.code}</span>
              </button>
            </div>
            <CurrencyPicker
              theme={theme}
              value={homeCurrency}
              onChange={onChangeHomeCurrency}
              quickCodes={quickCurrencyCodes}
              expanded={homeCurrencyExpanded}
              onToggleExpanded={setHomeCurrencyExpanded}
            />
          </div>
        )}
      </div>

      <div className="lg:hidden">
        <SegmentedControl
          theme={theme}
          ariaLabel="Settings sections"
          options={SETTINGS_SECTIONS}
          value={settingsSection}
          onChange={setSettingsSection}
        />
      </div>

      <div className={`space-y-3 ${settingsSection === 'shortcut' ? 'block animate-tab-left' : 'hidden lg:block'}`}>
          <div className={`p-4 rounded-3xl space-y-3 ${theme.card}`}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="min-w-0 flex-1">
                <h3 className={`text-xs font-display font-bold ${theme.textPrimary}`}>
                  {shortcutPlatform === 'android' ? 'Android Quick Shortcuts' : 'iOS Shortcut Installer'}
                </h3>
                <p className={`text-[11px] font-medium ${theme.textPrimary}`}>
                  {shortcutPlatform === 'android'
                    ? 'Log via Quick Settings, Lock Screen, or Back Tap without opening Tolv'
                    : 'Log directly via Action Button, Lock Screen, Control Center, or Siri'}
                </p>
              </div>
              <SegmentedControl
                theme={theme}
                variant="compact"
                soundMode="chip"
                ariaLabel="Shortcut platform"
                options={SHORTCUT_PLATFORM_OPTIONS}
                value={shortcutPlatform}
                onChange={setShortcutPlatform}
              />
            </div>

            {shortcutPlatform === 'ios' ? (
              <>
                <div className="space-y-1">
                  <label className={`text-[11px] font-display font-bold uppercase ${theme.textPrimary}`}>
                    Personal Shortcut URL
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      readOnly
                      aria-label="Personal Shortcut URL"
                      placeholder="Preparing token…"
                      value={personalShortcutUrl}
                      className={`flex-1 min-w-0 rounded-2xl px-3.5 py-2 text-xs leading-snug font-mono ${theme.input}`}
                    />
                    <button
                      type="button"
                      disabled={!personalShortcutUrl}
                      onClick={() => copyToClipboard(personalShortcutUrl, 'personalUrl')}
                      className={`px-3.5 py-2 rounded-full text-xs font-display font-bold shrink-0 tactile-press ${theme.pillIdle}`}
                    >
                      {copiedField === 'personalUrl' ? 'Copied!' : 'Copy'}
                    </button>
                  </div>
                </div>

                {personalShortcutUrl ? (
                  <div className="space-y-2">
                    <a
                      href={SHARED_ICLOUD_SHORTCUT_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => onInstallShortcut({ navigate: false })}
                      className={`block w-full py-3 px-4 rounded-full font-display font-bold text-xs text-center tactile-press ${theme.primaryBtnExpense}`}
                    >
                      Copy Personal URL &amp; Install Shortcut
                    </a>
                    {renderConnectionTestRow()}
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled
                    className={`w-full py-3 px-4 rounded-full font-display font-bold text-xs opacity-60 cursor-wait ${theme.primaryBtnExpense}`}
                  >
                    Preparing Personal URL…
                  </button>
                )}

                <div className={`pt-2 border-t border-dashed space-y-1.5 text-[11px] ${theme.divider} ${theme.textPrimary}`}>
                  <p className={`font-display font-bold ${theme.textAccent}`}>
                    Quick Setup:
                  </p>
                  <ol className="list-decimal list-inside space-y-1 leading-relaxed font-medium">
                    <li>Tap <strong>Copy Personal URL &amp; Install Shortcut</strong> above.</li>
                    <li>
                      Paste your Personal URL into Apple Shortcuts when prompted and confirm <strong>Add Shortcut</strong>.
                    </li>
                    <li>
                      Trigger <strong>Tolv</strong> anywhere on iOS — assign it to the <strong>Action Button</strong>,{' '}
                      <strong>Control Center</strong>, <strong>Lock Screen</strong>, <strong>Home Screen</strong>, or ask{' '}
                      <strong>Siri</strong>.
                    </li>
                  </ol>
                  <p className={`text-[11px] leading-relaxed ${theme.textPrimary}`}>
                    For custom automations using strict header auth, send <code className="font-mono">POST</code> requests to the clean endpoint below with <code className="font-mono">X-Shortcut-Token</code>.
                  </p>
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className={`text-xs font-display font-bold ${theme.textPrimary}`}>
                    HTTP Shortcuts (Headless)
                  </p>
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full border font-display font-bold shrink-0 ${theme.accentBadge} ${theme.badgeBorder}`}
                  >
                    Quick Tile · Lock Screen
                  </span>
                </div>
                <p className={`text-xs leading-relaxed ${theme.textPrimary}`}>
                  Logs expenses &amp; income via native Android pop-up dialogs with your token pre-filled — Tolv never
                  needs to open.
                </p>

                <div className={`space-y-2.5 text-xs ${theme.textPrimary}`}>
                  <div className={`${theme.well} p-3.5 rounded-2xl space-y-2.5`}>
                    {renderAndroidStepHeader(1, 'Install HTTP Shortcuts')}
                    <p className="leading-relaxed">
                      Install the free, open-source HTTP Shortcuts app from Google Play, then open it once.
                    </p>
                    <a
                      href={HTTP_SHORTCUTS_PLAY_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => playQuickChip()}
                      className={`px-3.5 py-2 rounded-full text-[11px] font-display font-bold inline-flex items-center gap-1.5 tactile-press ${theme.pillIdle}`}
                    >
                      <span>Get HTTP Shortcuts</span>
                      <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                    </a>
                  </div>

                  <div className={`${theme.well} p-3.5 rounded-2xl space-y-2.5`}>
                    {renderAndroidStepHeader(2, 'Download Your Shortcut File')}
                    <p className="leading-relaxed">
                      Save <code className="font-mono">tolv-android-shortcut.json</code> to your Downloads folder. Your
                      endpoint and <code className="font-mono">X-Shortcut-Token</code> are already included.
                    </p>
                    <button
                      type="button"
                      disabled={!shortcutEndpointUrl || !settings?.shortcut_token}
                      onClick={handleDownloadAndroidShortcut}
                      className={`w-full py-3 px-4 rounded-full font-display font-bold text-xs flex items-center justify-center gap-2 tactile-press ${
                        !shortcutEndpointUrl || !settings?.shortcut_token ? 'opacity-60 cursor-wait' : ''
                      } ${theme.primaryBtnExpense}`}
                    >
                      <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        {androidConfigDownloaded
                          ? 'Downloaded tolv-android-shortcut.json'
                          : 'Download Android Shortcut (.json)'}
                      </span>
                    </button>
                  </div>

                  <div className={`${theme.well} p-3.5 rounded-2xl space-y-2.5`}>
                    {renderAndroidStepHeader(3, 'Import & Verify')}
                    <ol className="list-decimal pl-5 space-y-1.5 leading-relaxed">
                      <li>
                        In HTTP Shortcuts, tap <strong>⋮</strong> (top right) → Import / Export →{' '}
                        <strong>Import from File</strong>.
                      </li>
                      <li>
                        Select <code className="font-mono">tolv-android-shortcut.json</code> from Downloads.
                      </li>
                      <li>
                        Tap <strong>Tolv Quick Log</strong> once (or <strong>Test Connection</strong> below) to confirm
                        wallets and categories load.
                      </li>
                    </ol>
                    {renderConnectionTestRow()}
                  </div>

                  <div className={`${theme.well} p-3.5 rounded-2xl space-y-2.5`}>
                    {renderAndroidStepHeader(4, 'Run While Locked or Without Opening Any App')}

                    <div className={`${theme.card} p-3 rounded-xl space-y-1.5`}>
                      <p className={`text-xs font-display font-bold ${theme.textAccent}`}>
                        Quick Settings Tile (Lock Screen &amp; Any Screen)
                      </p>
                      <ol className="list-decimal pl-5 space-y-1 leading-relaxed">
                        <li>Long-press Tolv Quick Log → Edit → Trigger &amp; Execution Settings.</li>
                        <li>
                          Enable <strong>Allow triggering via Quick Settings Tile</strong> and save.
                        </li>
                        <li>
                          Swipe down Quick Settings, tap Edit (pencil), and drag <strong>Trigger shortcut</strong> into
                          your active tiles.
                        </li>
                      </ol>
                    </div>

                    <div className={`${theme.card} p-3 rounded-xl space-y-1.5`}>
                      <p className={`text-xs font-display font-bold ${theme.textAccent}`}>
                        Lock Screen, Back Tap, or Side Key
                      </p>
                      <ol className="list-decimal pl-5 space-y-1 leading-relaxed">
                        <li>
                          In Trigger &amp; Execution Settings, enable{' '}
                          <strong>Allow triggering via secondary launcher app</strong> and save.
                        </li>
                        <li>
                          Assign <strong>Trigger shortcut</strong> in your Android settings:
                        </li>
                      </ol>
                      <ul className="list-disc pl-6 space-y-1 leading-relaxed">
                        <li>
                          <strong>Lock Screen:</strong> Settings → Wallpaper &amp; style → Lock screen → Shortcuts
                        </li>
                        <li>
                          <strong>Pixel Back Tap:</strong> Settings → System → Gestures → Quick Tap → Open app
                        </li>
                        <li>
                          <strong>Samsung Back Tap:</strong> Good Lock → RegiStar → Back-Tap → Open app
                        </li>
                        <li>
                          <strong>Samsung Side Key:</strong> Settings → Advanced features → Side button → Double press
                        </li>
                      </ul>
                    </div>

                    <div className={`${theme.card} p-3 rounded-xl space-y-1`}>
                      <p className={`text-xs font-display font-bold ${theme.textAccent}`}>
                        Home Screen 1-Tap Icon
                      </p>
                      <p className="leading-relaxed">
                        Long-press Tolv Quick Log → <strong>Place on Home Screen</strong> (or add a 1×1 HTTP Shortcuts
                        widget).
                      </p>
                    </div>

                    <p className="leading-relaxed pt-0.5">
                      <strong>Locked phone behavior:</strong> Triggering from the Lock Screen asks for your fingerprint
                      or PIN once before showing the pop-up prompts — Tolv and HTTP Shortcuts stay closed.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className={`p-4 rounded-3xl space-y-3 ${theme.card}`}>
            <div className="space-y-1">
              <label className={`text-[11px] font-display font-bold uppercase ${theme.textPrimary}`}>
                API Endpoint (POST · Header Auth)
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  readOnly
                  aria-label="Clean API Endpoint URL"
                  value={shortcutEndpointUrl}
                  className={`flex-1 min-w-0 rounded-2xl px-3.5 py-2 text-xs leading-snug font-mono ${theme.input}`}
                />
                <button
                  type="button"
                  disabled={!shortcutEndpointUrl}
                  onClick={() => copyToClipboard(shortcutEndpointUrl, 'apiUrl')}
                  className={`px-3.5 py-2 rounded-full text-xs font-display font-bold shrink-0 tactile-press ${theme.pillIdle}`}
                >
                  {copiedField === 'apiUrl' ? 'Copied!' : 'Copy'}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className={`text-[11px] font-display font-bold uppercase ${theme.textPrimary}`}>
                Shortcut Security Token (X-Shortcut-Token)
              </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                aria-label="Shortcut Security Token"
                value={settings?.shortcut_token || ''}
                className={`flex-1 min-w-0 rounded-2xl px-3.5 py-2 text-xs leading-snug font-mono ${theme.input}`}
              />
              <button
                type="button"
                disabled={!settings?.shortcut_token}
                onClick={() => copyToClipboard(settings?.shortcut_token, 'token')}
                className={`px-3.5 py-2 rounded-full text-xs font-display font-bold shrink-0 tactile-press ${theme.pillIdle}`}
              >
                {copiedField === 'token' ? 'Copied!' : 'Copy'}
              </button>
              <button
                type="button"
                disabled={isRotatingToken}
                onClick={onRegenerateToken}
                aria-label="Regenerate Shortcut Security Token"
                className={`w-9 h-9 rounded-full text-xs font-display font-bold flex items-center justify-center shrink-0 tactile-press ${theme.pillIdle} ${
                  isRotatingToken ? 'opacity-65 cursor-wait' : ''
                }`}
                title="Regenerate Token"
              >
                <RotateCw className={`w-3.5 h-3.5 ${isRotatingToken ? 'animate-spin' : ''}`} aria-hidden="true" />
              </button>
              </div>
            </div>
          </div>
          </div>

          {renderSessionCard('hidden lg:flex')}
        </div>

        <div className="contents lg:block lg:col-span-6 xl:col-span-7">
          <div className={`space-y-2.5 ${settingsSection === 'budgets' ? 'block animate-tab-right' : 'hidden lg:block'}`}>
            <div className="flex items-center justify-between px-1">
              <span className={`text-[11px] font-display font-bold ${theme.textMuted}`}>
                {categories.length} Categories
              </span>
              <button
                type="button"
                onClick={onOpenNewCategory}
                className={`text-xs px-3.5 py-1.5 rounded-full font-display font-bold tactile-press ${theme.pillActive}`}
              >
                + Add Category
              </button>
            </div>

            <div className="space-y-2 md:space-y-0 md:grid md:grid-cols-2 md:gap-2.5 lg:grid-cols-1 lg:gap-2 xl:grid-cols-2 xl:gap-2.5">
            {categories.map((category, index) => {
              const spent = currentMonthSpendByCat[category.id] || 0;
              const budget = Number(category.monthly_budget) || 0;
              const usagePct = budget > 0 ? Math.round((spent / budget) * 100) : 0;

              return (
                <div
                  key={category.id}
                  className={`p-3 rounded-2xl space-y-2 ${theme.listRow}`}
                >
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenEditCategory(category)}
                      className="flex items-center gap-2.5 min-w-[140px] flex-1 text-left cursor-pointer tactile-press"
                    >
                    {(() => {
                      const badgeColor = getCategoryAccentColor(category, index);
                      return (
                        <span
                          className={`w-8 h-8 rounded-2xl flex items-center justify-center shrink-0 ${theme.iconBadge}`}
                          style={{ backgroundColor: badgeColor, color: getContrastInkColor(badgeColor, theme.isDark) }}
                        >
                          <AppIcon icon={category.icon} fallback="circle-dollar-sign" className="w-4 h-4" />
                        </span>
                      );
                    })()}
                      <div className="min-w-0">
                        <p className={`text-xs font-display font-bold truncate ${theme.textPrimary}`}>{category.name}</p>
                        <p className={`text-[11px] font-semibold capitalize ${usagePct > 100 ? theme.expenseText : theme.textMuted}`}>
                          {category.type} {budget > 0 ? `· ${usagePct}% of limit` : ''}
                        </p>
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5 tabular-nums shrink-0">
                      {category.type === 'expense' && (
                        <span className={`text-xs font-display font-bold mr-1 ${theme.textAccent}`}>
                          {privacyMode ? `${homeCurrencyMeta.symbol}••••` : formatCurrencyAmount(spent, homeCurrency)}
                          {budget > 0
                            ? ` / ${privacyMode ? `${homeCurrencyMeta.symbol}••••` : formatCurrencyAmount(budget, homeCurrency)}`
                            : ''}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenEditCategory(category)}
                        className={`px-3 py-1 rounded-full text-[10.5px] font-display font-bold tactile-press ${theme.pillIdle}`}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${category.name} category`}
                        onClick={() => onDeleteCategory(category.id)}
                        className={`min-w-[28px] h-7 px-2 rounded-full text-[10.5px] font-display font-bold flex items-center justify-center tactile-press ${
                          pendingDeleteId === category.id ? theme.dangerBtn : `${theme.textMuted} ${theme.expenseHoverText}`
                        }`}
                      >
                        {pendingDeleteId === category.id ? 'Confirm' : <X className="w-3.5 h-3.5" aria-hidden="true" />}
                      </button>
                    </div>
                  </div>
                  {budget > 0 && category.type === 'expense' && (
                    <ProgressBar theme={theme} percentage={usagePct} heightClass="h-2.5" />
                  )}
                </div>
                );
              })}
            </div>
          </div>
        </div>

        {renderSessionCard('flex lg:hidden')}
      </div>
    </div>
  );
}
