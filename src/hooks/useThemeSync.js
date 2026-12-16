import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import {
  CUSTOM_THEMES_KEY,
  SURFACE_STYLE_KEY,
  THEME_KEY,
  THEME_MODE_KEY,
  THEME_UPDATED_AT_KEY
} from '../constants';
import { isMissingColumnError } from '../ledger';
import { compactOutboxOps, createOutboxOp } from '../outbox';
import {
  THEME_OWNER_KEY,
  applyThemeToDocument,
  buildCloudThemePayload,
  getThemeTokens,
  loadCustomThemes,
  loadInitialThemePreferences,
  mergeCloudThemePayload,
  normalizeSurfaceStyle,
  resolveThemeDefinition,
  sanitizeCustomTheme,
  saveCustomThemes,
  synthesizeFullPalette
} from '../themes';

export function useThemeSync({
  userId,
  mountedRef,
  outboxActiveOpIdRef,
  mutateOutbox,
  broadcastSyncEvent,
  scheduleOutboxDrain,
  syncHandlersRef
}) {
  const [customThemes, setCustomThemes] = useState(() => loadCustomThemes());
  const [initialThemePrefs] = useState(() => loadInitialThemePreferences(customThemes));
  const [themePref, setThemePref] = useState(initialThemePrefs.family);
  const [themeMode, setThemeMode] = useState(initialThemePrefs.mode);
  const [surfaceStyle, setSurfaceStyle] = useState(() => {
    try { return normalizeSurfaceStyle(localStorage.getItem(SURFACE_STYLE_KEY)); } catch { return 'tactile'; }
  });
  const [themeSyncStatus, setThemeSyncStatus] = useState(() =>
    typeof navigator !== 'undefined' && navigator.onLine ? 'local' : 'offline'
  );
  const [previewState, setPreviewState] = useState(null);
  const [systemPrefersDark, setSystemPrefersDark] = useState(() =>
    window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)').matches : true
  );

  const [initialThemeUpdatedAt] = useState(() => {
    try { return localStorage.getItem(THEME_UPDATED_AT_KEY) || ''; } catch { return ''; }
  });
  const themeUpdatedAtRef = useRef(initialThemeUpdatedAt);
  const themeOwnerRef = useRef(
    (() => {
      try {
        return localStorage.getItem(THEME_OWNER_KEY) || '';
      } catch {
        return '';
      }
    })()
  );
  const cloudThemeSyncTimerRef = useRef(null);
  const userSettingsHasThemePrefsRef = useRef(false);
  const themeSnapshotRef = useRef({
    family: themePref,
    mode: themeMode,
    surfaceStyle,
    customThemes,
    updatedAt: initialThemeUpdatedAt
  });

  useEffect(() => {
    themeSnapshotRef.current = {
      family: themePref,
      mode: themeMode,
      surfaceStyle,
      customThemes,
      updatedAt: themeUpdatedAtRef.current
    };
  }, [themePref, themeMode, surfaceStyle, customThemes]);

  const scheduleCloudThemePushRef = useRef(null);

  const pushThemePrefsNow = useCallback(
    async (overrideSnapshot = null, { queueOnFailure = true } = {}) => {
      if (!userId) return false;
      const snapshot = overrideSnapshot || themeSnapshotRef.current;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (mountedRef.current) setThemeSyncStatus('offline');
        if (queueOnFailure) scheduleCloudThemePushRef.current?.(snapshot, { immediateQueue: true });
        return false;
      }
      const payload = buildCloudThemePayload(snapshot);
      if (mountedRef.current) setThemeSyncStatus('syncing');
      try {
        const tasks = [supabase.auth.updateUser({ data: { Tolv_theme_prefs: payload } })];
        if (userSettingsHasThemePrefsRef.current) {
          tasks.push(
            supabase
              .from('user_settings')
              .update({ theme_prefs: payload })
              .eq('user_id', userId)
          );
        }
        const [authRes, settingsRes] = await Promise.all(tasks);
        if (authRes?.error) throw authRes.error;
        if (settingsRes?.error && !isMissingColumnError(settingsRes.error)) {
          throw settingsRes.error;
        }
        if (mountedRef.current) setThemeSyncStatus('synced');
        return true;
      } catch (err) {
        if (queueOnFailure) {
          scheduleCloudThemePushRef.current?.(snapshot, { immediateQueue: true });
          return false;
        }
        if (mountedRef.current) setThemeSyncStatus('local');
        throw err;
      }
    },
    [userId, mountedRef]
  );

  const scheduleCloudThemePush = useCallback(
    (partialOverride = {}, { immediateQueue = false } = {}) => {
      const nowIso = partialOverride.updatedAt || new Date().toISOString();
      themeUpdatedAtRef.current = nowIso;
      try { localStorage.setItem(THEME_UPDATED_AT_KEY, nowIso); } catch {}
      if (userId) {
        themeOwnerRef.current = userId;
        try { localStorage.setItem(THEME_OWNER_KEY, userId); } catch {}
      }
      const nextSnapshot = {
        ...themeSnapshotRef.current,
        ...partialOverride,
        updatedAt: nowIso
      };
      themeSnapshotRef.current = nextSnapshot;
      if (!userId) return;

      const enqueueThemeOp = () => {
        const op = createOutboxOp({
          userId,
          action: 'sync_theme_prefs',
          entityId: 'theme_prefs',
          snapshot: nextSnapshot
        });
        mutateOutbox((ops) => compactOutboxOps(ops, op, { activeOpId: outboxActiveOpIdRef.current }));
        broadcastSyncEvent('outbox_updated');
        if (typeof navigator !== 'undefined' && navigator.onLine) {
          setThemeSyncStatus('syncing');
          scheduleOutboxDrain(0);
        } else {
          setThemeSyncStatus('offline');
        }
      };

      if (immediateQueue || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        clearTimeout(cloudThemeSyncTimerRef.current);
        cloudThemeSyncTimerRef.current = null;
        enqueueThemeOp();
        return;
      }
      setThemeSyncStatus('syncing');
      clearTimeout(cloudThemeSyncTimerRef.current);
      cloudThemeSyncTimerRef.current = setTimeout(() => {
        cloudThemeSyncTimerRef.current = null;
        enqueueThemeOp();
      }, 850);
    },
    [userId, outboxActiveOpIdRef, mutateOutbox, broadcastSyncEvent, scheduleOutboxDrain]
  );

  useEffect(() => {
    scheduleCloudThemePushRef.current = scheduleCloudThemePush;
  }, [scheduleCloudThemePush]);

  useEffect(() => {
    if (!syncHandlersRef?.current) return undefined;
    const handlers = syncHandlersRef.current;
    handlers.syncThemePrefs = (snap) => pushThemePrefsNow(snap, { queueOnFailure: false });
    return () => {
      if (handlers.syncThemePrefs) handlers.syncThemePrefs = null;
    };
  }, [syncHandlersRef, pushThemePrefsNow]);

  const flushPendingThemeTimer = useCallback(() => {
    if (cloudThemeSyncTimerRef.current) {
      clearTimeout(cloudThemeSyncTimerRef.current);
      cloudThemeSyncTimerRef.current = null;
      scheduleCloudThemePushRef.current?.(themeSnapshotRef.current, { immediateQueue: true });
    }
  }, []);

  const handleSetThemeMode = useCallback(
    (nextMode) => {
      if (nextMode !== 'dark' && nextMode !== 'light' && nextMode !== 'system') return;
      setThemeMode(nextMode);
      scheduleCloudThemePush({ mode: nextMode });
    },
    [scheduleCloudThemePush]
  );

  const handleSelectTheme = useCallback(
    (nextFamily, nextMode = null) => {
      setPreviewState(null);
      setThemePref(nextFamily);
      const validMode = nextMode === 'dark' || nextMode === 'light' || nextMode === 'system' ? nextMode : null;
      if (validMode) setThemeMode(validMode);
      scheduleCloudThemePush({
        family: nextFamily,
        ...(validMode ? { mode: validMode } : {})
      });
    },
    [scheduleCloudThemePush]
  );

  const handleChangeSurfaceStyle = useCallback(
    (nextStyle) => {
      const normalized = normalizeSurfaceStyle(nextStyle);
      setSurfaceStyle(normalized);
      scheduleCloudThemePush({ surfaceStyle: normalized });
    },
    [scheduleCloudThemePush]
  );

  const handleSaveCustomTheme = useCallback(
    (draftTheme, nextMode = null) => {
      const currentList = themeSnapshotRef.current.customThemes || customThemes;
      const customId =
        draftTheme.id ||
        `custom-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Date.now()}`;
      const nextEntry = sanitizeCustomTheme(
        {
          id: customId,
          name: draftTheme.name,
          dark: draftTheme.dark,
          light: draftTheme.light,
          updatedAt: new Date().toISOString()
        },
        currentList.length + 1
      );
      const exists = currentList.some((item) => item.id === nextEntry.id);
      const nextList = exists
        ? currentList.map((item) => (item.id === nextEntry.id ? nextEntry : item))
        : [nextEntry, ...currentList];
      const savedList = saveCustomThemes(nextList);
      setCustomThemes(savedList);
      const nextFamily = `custom:${nextEntry.id}`;
      setThemePref(nextFamily);
      const validMode = nextMode === 'dark' || nextMode === 'light' || nextMode === 'system' ? nextMode : null;
      if (validMode) setThemeMode(validMode);
      scheduleCloudThemePush({
        customThemes: savedList,
        family: nextFamily,
        ...(validMode ? { mode: validMode } : {})
      });
      return nextEntry;
    },
    [customThemes, scheduleCloudThemePush]
  );

  const handleDeleteCustomTheme = useCallback(
    (customId) => {
      const currentList = themeSnapshotRef.current.customThemes || customThemes;
      const savedList = saveCustomThemes(currentList.filter((item) => item.id !== customId));
      setCustomThemes(savedList);
      const nextFamily = themePref === `custom:${customId}` ? 'default' : themePref;
      if (nextFamily !== themePref) {
        setThemePref(nextFamily);
      }
      scheduleCloudThemePush({ customThemes: savedList, family: nextFamily });
      return true;
    },
    [customThemes, themePref, scheduleCloudThemePush]
  );

  const reconcileRemoteTheme = useCallback(
    (authRemotePrefs, dbRemotePrefs) => {
      const authTs = Date.parse(authRemotePrefs?.updatedAt || '') || 0;
      const dbTs = Date.parse(dbRemotePrefs?.updatedAt || '') || 0;
      const remoteThemePayload =
        authRemotePrefs && dbRemotePrefs
          ? authTs >= dbTs
            ? authRemotePrefs
            : dbRemotePrefs
          : authRemotePrefs || dbRemotePrefs || null;

      let localOwner = themeOwnerRef.current;
      if (!localOwner) {
        try {
          localOwner = localStorage.getItem(THEME_OWNER_KEY) || '';
        } catch {
          localOwner = '';
        }
      }
      const isForeignLocalOwner = Boolean(userId && localOwner && localOwner !== userId);
      const effectiveLocal = isForeignLocalOwner
        ? {
            family: 'default',
            mode: 'dark',
            surfaceStyle: 'tactile',
            customThemes: [],
            updatedAt: ''
          }
        : themeSnapshotRef.current;

      if (userId) {
        themeOwnerRef.current = userId;
        try { localStorage.setItem(THEME_OWNER_KEY, userId); } catch {}
      }

      if (remoteThemePayload && typeof remoteThemePayload === 'object') {
        const mergedPrefs = mergeCloudThemePayload(effectiveLocal, remoteThemePayload);
        if (mergedPrefs.changed || isForeignLocalOwner) {
          const persistedCustom = saveCustomThemes(mergedPrefs.customThemes);
          setCustomThemes(persistedCustom);
          setThemePref(mergedPrefs.family);
          setThemeMode(mergedPrefs.mode);
          setSurfaceStyle(mergedPrefs.surfaceStyle);
          themeUpdatedAtRef.current = mergedPrefs.updatedAt || '';
          try {
            if (mergedPrefs.updatedAt) localStorage.setItem(THEME_UPDATED_AT_KEY, mergedPrefs.updatedAt);
            else localStorage.removeItem(THEME_UPDATED_AT_KEY);
          } catch {}
        }
        if (mergedPrefs.needsPush && !isForeignLocalOwner) {
          pushThemePrefsNow(mergedPrefs);
        } else {
          setThemeSyncStatus('synced');
        }
        return;
      }

      if (isForeignLocalOwner) {
        const clearedCustom = saveCustomThemes([]);
        setCustomThemes(clearedCustom);
        setThemePref('default');
        setThemeMode('dark');
        setSurfaceStyle('tactile');
        themeUpdatedAtRef.current = '';
        try { localStorage.removeItem(THEME_UPDATED_AT_KEY); } catch {}
        setThemeSyncStatus('synced');
        return;
      }

      const snap = themeSnapshotRef.current;
      const hasLocalPrefs =
        snap.customThemes.length > 0 ||
        snap.family !== 'default' ||
        snap.mode !== 'dark' ||
        snap.surfaceStyle !== 'tactile';
      if (hasLocalPrefs) {
        const nowIso = snap.updatedAt || new Date().toISOString();
        themeUpdatedAtRef.current = nowIso;
        try { localStorage.setItem(THEME_UPDATED_AT_KEY, nowIso); } catch {}
        pushThemePrefsNow({ ...snap, updatedAt: nowIso });
      } else {
        setThemeSyncStatus('synced');
      }
    },
    [userId, pushThemePrefsNow]
  );

  const handleThemeStorageEvent = useCallback((event) => {
    if (event.key === THEME_KEY) {
      setThemePref(event.newValue || 'default');
      return true;
    }
    if (event.key === THEME_MODE_KEY) {
      setThemeMode(event.newValue || 'dark');
      return true;
    }
    if (event.key === SURFACE_STYLE_KEY) {
      setSurfaceStyle(normalizeSurfaceStyle(event.newValue));
      return true;
    }
    if (event.key === THEME_UPDATED_AT_KEY) {
      themeUpdatedAtRef.current = event.newValue || '';
      return true;
    }
    if (event.key === THEME_OWNER_KEY) {
      themeOwnerRef.current = event.newValue || '';
      return true;
    }
    if (event.key === CUSTOM_THEMES_KEY) {
      setCustomThemes(loadCustomThemes());
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    try { localStorage.setItem(SURFACE_STYLE_KEY, surfaceStyle); } catch {}
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.surfaceStyle = surfaceStyle;
    }
  }, [surfaceStyle]);

  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event) => setSystemPrefersDark(event.matches);
    mediaQuery.addEventListener('change', onChange);
    return () => mediaQuery.removeEventListener('change', onChange);
  }, []);

  const activeThemeDef = useMemo(() => {
    if (previewState) {
      const variant = previewState.activeVariant === 'light' ? 'light' : 'dark';
      const darkPalette = synthesizeFullPalette(previewState.dark);
      const lightPalette = synthesizeFullPalette(previewState.light);
      return {
        id: 'custom-preview',
        family: 'preview',
        pref: 'preview',
        mode: variant,
        resolvedMode: variant,
        name: 'Custom Preview',
        shortName: 'Preview',
        displayName: `Custom Preview · ${variant === 'dark' ? 'Dark' : 'Light'}`,
        isCustom: true,
        palette: variant === 'light' ? lightPalette : darkPalette,
        darkPalette,
        lightPalette
      };
    }
    return resolveThemeDefinition(themePref, themeMode, systemPrefersDark, customThemes);
  }, [previewState, themePref, themeMode, systemPrefersDark, customThemes]);

  const isDark = activeThemeDef.palette.isDark;
  const theme = useMemo(() => getThemeTokens(activeThemeDef), [activeThemeDef]);

  useEffect(() => {
    try {
      localStorage.setItem(THEME_KEY, themePref);
      localStorage.setItem(THEME_MODE_KEY, themeMode);
    } catch {}
    applyThemeToDocument(activeThemeDef);
  }, [themePref, themeMode, activeThemeDef]);

  useEffect(() => () => {
    clearTimeout(cloudThemeSyncTimerRef.current);
  }, []);

  return {
    customThemes,
    themePref,
    themeMode,
    surfaceStyle,
    themeSyncStatus,
    setThemeSyncStatus,
    systemPrefersDark,
    previewState,
    setPreviewState,
    userSettingsHasThemePrefsRef,
    theme,
    isDark,
    pushThemePrefsNow,
    scheduleCloudThemePush,
    flushPendingThemeTimer,
    handleSetThemeMode,
    handleSelectTheme,
    handleChangeSurfaceStyle,
    handleSaveCustomTheme,
    handleDeleteCustomTheme,
    reconcileRemoteTheme,
    handleThemeStorageEvent
  };
}
