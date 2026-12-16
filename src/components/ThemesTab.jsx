import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Dices,
  HardDrive,
  Moon,
  Palette,
  Sparkles,
  Sun,
  Utensils,
  WifiOff,
  X
} from 'lucide-react';
import {
  BUILT_IN_THEME_FAMILIES,
  createStarterPalette,
  deriveOppositePalette,
  ensureAccessibleColor,
  generateHarmoniousPalettePair,
  getContrastRatio,
  isValidHex,
  normalizeHex,
  pickBestContrastInk,
  sanitizeCustomTheme,
  synthesizeFullPalette
} from '../themes';
import { getCurrencyMeta } from '../currencies';
import { playError, playQuickChip, playSuccess, playSurprise } from '../sounds';
import { useLedgerState, useUiState, useWorkspaceActions } from '../hooks/useWorkspace';
import { SegmentedControl, SelectionChip } from './Controls';

const STUDIO_VIEWS = [
  {
    id: 'gallery',
    ariaLabel: 'Themes',
    label: (
      <span className="inline-flex items-center gap-1.5">
        <Palette className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Themes</span>
      </span>
    )
  },
  {
    id: 'builder',
    ariaLabel: 'Custom',
    label: (
      <span className="inline-flex items-center gap-1.5">
        <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Custom</span>
      </span>
    )
  }
];

const MODE_OPTIONS = [
  { id: 'system', label: 'Auto' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' }
];

const EDIT_VARIANT_OPTIONS = [
  {
    id: 'dark',
    ariaLabel: 'Dark Mode',
    label: (
      <span className="inline-flex items-center gap-1.5">
        <Moon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Dark Mode</span>
      </span>
    )
  },
  {
    id: 'light',
    ariaLabel: 'Light Mode',
    label: (
      <span className="inline-flex items-center gap-1.5">
        <Sun className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Light Mode</span>
      </span>
    )
  }
];

const GALLERY_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'curated', label: 'Curated' },
  { id: 'custom', label: 'Custom' }
];

const PRIMARY_COLOR_FIELDS = [
  { key: 'canvas', label: 'Background', hint: 'Main app canvas' },
  { key: 'surface', label: 'Card Surface', hint: 'Cards, sheets & keys' },
  { key: 'well', label: 'Well & Input', hint: 'Recessed pills & fields' },
  { key: 'accent', label: 'Primary Accent', hint: 'Buttons, lens & highlights' },
  { key: 'textPrimary', label: 'Primary Text', hint: 'Headings & numerals' },
  { key: 'outline', label: 'Border & Ink', hint: 'Outlines & drop shadows' }
];

const ADVANCED_COLOR_FIELDS = [
  { key: 'income', label: 'Income Color', hint: 'Deposits & savings' },
  { key: 'expense', label: 'Expense Color', hint: 'Spend & alerts' },
  { key: 'transfer', label: 'Transfer Color', hint: 'Transfers & splits' },
  { key: 'info', label: 'Info Color', hint: 'Highlights & payback' },
  { key: 'textMuted', label: 'Muted Text', hint: 'Captions & metadata' },
  { key: 'border', label: 'Card Border', hint: 'Subtle dividers' }
];

function ThemeVariantTile({
  palette,
  modeLabel,
  modeIcon,
  currencySymbol = '₹',
  isSignatureDark = false,
  isSignatureLight = false,
  isSelectedVariant = false,
  isSoft = false,
  onClick
}) {
  const resolved = useMemo(
    () => synthesizeFullPalette(palette, { isSignatureDark, isSignatureLight }),
    [palette, isSignatureDark, isSignatureLight]
  );
  const previewBorder = resolved.isDark ? resolved.border : 'rgba(20, 21, 24, 0.14)';
  const previewElevatedBorder = resolved.isDark ? resolved.borderStrong : 'rgba(20, 21, 24, 0.18)';

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Apply ${modeLabel} variant`}
      aria-pressed={isSelectedVariant}
      className={`text-left rounded-2xl p-2 space-y-1.5 ${isSoft ? 'border' : 'border-2'} transition-transform cursor-pointer tactile-press relative overflow-hidden ${
        isSelectedVariant ? 'ring-2 ring-offset-1 scale-[1.01]' : 'opacity-92 hover:opacity-100'
      }`}
      style={{
        backgroundColor: resolved.canvas,
        borderColor: isSelectedVariant ? resolved.focus : isSoft ? previewElevatedBorder : resolved.outline,
        color: resolved.textPrimary,
        '--tw-ring-color': resolved.focus,
        '--tw-ring-offset-color': resolved.canvas
      }}
    >
      <div className="flex items-center justify-between gap-1">
        <span
          className="text-[9.5px] font-display font-bold flex items-center gap-1 truncate"
          style={{ color: resolved.textSecondary }}
        >
          <span aria-hidden="true">{modeIcon}</span>
          <span>{modeLabel}</span>
        </span>
        <span
          className="w-2 h-2 rounded-full border shrink-0"
          style={{ backgroundColor: resolved.accent, borderColor: isSoft ? previewBorder : resolved.outline }}
        />
      </div>

      <div
        className="rounded-xl p-1.5 border space-y-1.5"
        style={{
          backgroundColor: resolved.surface,
          borderColor: isSoft ? previewBorder : isSignatureLight ? resolved.outline : resolved.borderStrong,
          boxShadow: isSoft
            ? resolved.isDark
              ? '0 2px 8px -2px rgba(0, 0, 0, 0.36)'
              : '0 2px 8px -2px rgba(20, 21, 24, 0.07)'
            : `0 2px 0 ${resolved.outline}`
        }}
      >
        <div className="flex items-center justify-between gap-1">
          <span className="text-[10px] font-display font-bold tabular-nums truncate" style={{ color: resolved.textPrimary }}>
            {currencySymbol}12k
          </span>
          <span className="text-[9px] font-display font-bold tabular-nums truncate" style={{ color: resolved.expenseText }}>
            -{currencySymbol}420
          </span>
        </div>
        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-0.5">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: resolved.income }} />
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: resolved.expense }} />
          </div>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[8.5px] font-display ${isSoft ? 'font-bold' : 'font-extrabold border'} leading-none`}
            style={{
              backgroundColor: resolved.activeSurface,
              color: resolved.activeInk,
              ...(isSoft ? {} : { borderColor: resolved.outline })
            }}
          >
            Save
          </span>
        </div>
      </div>
    </button>
  );
}

function ThemeFullPreview({ palette, currencySymbol = '₹', isSignatureLight = false, isSignatureDark = false, isSoft = false }) {
  const resolved = useMemo(
    () => synthesizeFullPalette(palette, { isSignatureLight, isSignatureDark }),
    [palette, isSignatureLight, isSignatureDark]
  );
  const previewBorder = resolved.isDark ? resolved.border : 'rgba(20, 21, 24, 0.14)';
  const previewElevatedBorder = resolved.isDark ? resolved.borderStrong : 'rgba(20, 21, 24, 0.18)';

  return (
    <div
      className={`rounded-2xl p-3.5 space-y-2.5 ${isSoft ? 'border' : 'border-2'} transition-colors`}
      style={{
        backgroundColor: resolved.canvas,
        borderColor: isSoft ? previewElevatedBorder : resolved.outline,
        color: resolved.textPrimary
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="w-2.5 h-2.5 rounded-full border shrink-0"
            style={{ backgroundColor: resolved.accent, borderColor: isSoft ? previewBorder : resolved.outline }}
          />
          <span className="text-xs font-display font-bold truncate" style={{ color: resolved.textPrimary }}>
            {currencySymbol}24,850
          </span>
        </div>
        <span
          className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-display font-bold ${isSoft ? '' : 'border'}`}
          style={{
            backgroundColor: resolved.income,
            color: pickBestContrastInk(resolved.income, resolved.outline, '#FFFFFF'),
            ...(isSoft ? {} : { borderColor: resolved.outline })
          }}
        >
          +12%
        </span>
      </div>

      <div
        className={`rounded-xl p-2.5 ${isSoft ? 'border' : 'border-2'} space-y-2`}
        style={{
          backgroundColor: resolved.surface,
          borderColor: isSoft ? previewBorder : isSignatureLight ? resolved.outline : resolved.borderStrong,
          boxShadow: isSoft
            ? resolved.isDark
              ? '0 4px 12px -4px rgba(0, 0, 0, 0.42)'
              : '0 4px 12px -4px rgba(20, 21, 24, 0.08)'
            : `0 3px 0 ${resolved.outline}`
        }}
      >
        <div className="flex items-center justify-between gap-1.5">
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-display font-bold"
            style={{ backgroundColor: resolved.well, color: resolved.textSecondary }}
          >
            <span>Food</span>
            <Utensils className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
          </span>
          <span className="text-xs font-display font-bold tabular-nums" style={{ color: resolved.expenseText }}>
            -{currencySymbol}420
          </span>
        </div>

        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1">
            <span
              className="w-5 h-5 rounded-md text-[10px] font-display font-bold flex items-center justify-center border"
              style={{
                backgroundColor: resolved.elevated,
                borderColor: isSoft ? previewBorder : resolved.outline,
                color: resolved.textPrimary
              }}
            >
              7
            </span>
            <span
              className="w-5 h-5 rounded-md text-[10px] font-display font-bold flex items-center justify-center border"
              style={{
                backgroundColor: resolved.elevated,
                borderColor: isSoft ? previewBorder : resolved.outline,
                color: resolved.expenseText
              }}
            >
              −
            </span>
          </div>
          <span
            className={`px-2.5 py-0.5 rounded-full text-[10px] font-display ${isSoft ? 'font-bold' : 'font-extrabold border'}`}
            style={{
              backgroundColor: resolved.activeSurface,
              color: resolved.activeInk,
              ...(isSoft ? {} : { borderColor: resolved.outline })
            }}
          >
            Save Expense
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div className="flex items-center gap-1">
          {[resolved.income, resolved.expense, resolved.transfer, resolved.info].map((hex, i) => (
            <span
              key={i}
              className="w-3 h-3 rounded-full border"
              style={{ backgroundColor: hex, borderColor: isSoft ? previewBorder : resolved.outline }}
            />
          ))}
        </div>
        <div
          className="px-2.5 py-1 rounded-full border flex items-center gap-1.5"
          style={{
            backgroundColor: resolved.dockBg,
            borderColor: isSoft ? previewElevatedBorder : resolved.outline
          }}
        >
          <span className="w-2.5 h-2 rounded-full" style={{ backgroundColor: resolved.activeSurface }} />
          <span className="w-2 h-2 rounded-full opacity-45" style={{ backgroundColor: resolved.textSecondary }} />
          <span className="w-2 h-2 rounded-full opacity-45" style={{ backgroundColor: resolved.textSecondary }} />
        </div>
      </div>
    </div>
  );
}

function ColorSlotInput({ theme, label, hint, value, autoValue, isOptional = false, onChange, onReset }) {
  const effectiveHex = value || autoValue;
  const [draftText, setDraftText] = useState(null);
  const textValue = draftText ?? effectiveHex;

  const handleHexTextChange = (raw) => {
    setDraftText(raw);
    if (isValidHex(raw)) {
      onChange(normalizeHex(raw));
    }
  };

  const handleHexBlur = () => {
    if (draftText !== null && isValidHex(draftText)) {
      onChange(normalizeHex(draftText));
    }
    setDraftText(null);
  };

  return (
    <div className={`p-2.5 rounded-2xl flex items-center justify-between gap-2.5 ${theme.cardSubtle}`}>
      <div className="flex items-center gap-2.5 min-w-0">
        <label
          title={`Pick ${label}`}
          className={`relative w-9 h-9 rounded-full border shrink-0 cursor-pointer tactile-press flex items-center justify-center ${theme.badgeBorder}`}
          style={{ backgroundColor: effectiveHex }}
        >
          <input
            type="color"
            aria-label={`${label} color picker`}
            value={effectiveHex}
            onChange={(e) => onChange(normalizeHex(e.target.value))}
            className="sr-only"
          />
        </label>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <p className={`text-xs font-display font-bold truncate ${theme.textPrimary}`}>{label}</p>
            {isOptional && !value && (
              <span className={`text-[9.5px] px-1.5 rounded-full font-display font-bold ${theme.well} ${theme.textMuted}`}>
                Auto
              </span>
            )}
          </div>
          <p className={`text-[10.5px] font-medium truncate ${theme.textMuted}`}>{hint}</p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {isOptional && value && onReset && (
          <button
            type="button"
            onClick={() => {
              playQuickChip();
              onReset();
            }}
            title={`Reset ${label} to auto`}
            className={`px-2 py-1 rounded-full text-[10px] font-display font-bold tactile-press ${theme.pillIdle}`}
          >
            Auto
          </button>
        )}
        <input
          type="text"
          aria-label={`${label} hex code`}
          value={textValue}
          onChange={(e) => handleHexTextChange(e.target.value)}
          onBlur={handleHexBlur}
          maxLength={7}
          className={`min-w-0 w-[78px] md:w-[82px] rounded-xl px-2 py-1.5 text-[16px] md:text-[11px] font-mono font-bold uppercase text-center focus:outline-none ${theme.input}`}
        />
      </div>
    </div>
  );
}

const SURFACE_DEPTH_OPTIONS = [
  { id: 'tactile', label: 'Tactile' },
  { id: 'soft', label: 'Soft' }
];

export function ThemesTab(props = {}) {
  const wsState = useUiState();
  const wsLedger = useLedgerState();
  const wsActions = useWorkspaceActions();
  const homeCurrencySymbol = getCurrencyMeta(props.homeCurrency ?? wsLedger?.homeCurrency ?? 'INR').symbol;

  const theme = props.theme ?? wsState.theme;
  const tabTransitionClass = props.tabTransitionClass ?? wsState.tabTransitionClass;
  const themePref = props.themePref ?? wsState.themePref;
  const themeMode = props.themeMode ?? wsState.themeMode;
  const setThemeMode = props.setThemeMode ?? wsActions.handleSetThemeMode;
  const surfaceStyle = props.surfaceStyle ?? wsState?.surfaceStyle ?? 'tactile';
  const onChangeSurfaceStyle =
    props.onChangeSurfaceStyle ?? wsActions?.handleChangeSurfaceStyle ?? null;
  const themeSyncStatus = props.themeSyncStatus ?? wsState?.themeSyncStatus ?? 'local';
  const systemPrefersDark = props.systemPrefersDark ?? wsState.systemPrefersDark;
  const customThemes = props.customThemes ?? wsState.customThemes;
  const onSelectTheme = props.onSelectTheme ?? wsActions.handleSelectTheme;
  const onSaveCustomTheme = props.onSaveCustomTheme ?? wsActions.handleSaveCustomTheme;
  const onDeleteCustomTheme = props.onDeleteCustomTheme ?? wsActions.deleteCustomTheme;
  const pendingDeleteId = props.pendingDeleteId ?? wsState.pendingDeleteId;
  const onPreviewTheme = props.onPreviewTheme ?? wsActions.setPreviewState;
  const onBackToSettings =
    props.onBackToSettings ?? (() => wsActions.selectTab('settings'));
  const showToast = props.showToast ?? wsActions.showToast;
  const copyToClipboard = props.copyToClipboard ?? wsActions.copyToClipboard;
  const [studioView, setStudioView] = useState('gallery');
  const [galleryFilter, setGalleryFilter] = useState('all');
  const studioScrollRef = useRef(null);

  const resolvedMode = themeMode === 'system' ? (systemPrefersDark ? 'dark' : 'light') : themeMode;

  const createInitialDraft = () => {
    if (themePref.startsWith('custom:')) {
      const activeCustom = customThemes.find((t) => `custom:${t.id}` === themePref);
      if (activeCustom) {
        return {
          editingId: activeCustom.id,
          name: activeCustom.name,
          activeVariant: resolvedMode,
          dark: { ...activeCustom.dark },
          light: { ...activeCustom.light }
        };
      }
    }

    const baseDark = {
      canvas: theme.darkPalette?.canvas || createStarterPalette('dark').canvas,
      surface: theme.darkPalette?.surface || createStarterPalette('dark').surface,
      well: theme.darkPalette?.well || createStarterPalette('dark').well,
      accent: theme.darkPalette?.accent || createStarterPalette('dark').accent,
      textPrimary: theme.darkPalette?.textPrimary || createStarterPalette('dark').textPrimary,
      outline: theme.darkPalette?.outline || createStarterPalette('dark').outline,
      textMuted: null,
      border: null,
      income: null,
      expense: null,
      transfer: null,
      info: null
    };
    const baseLight = {
      canvas: theme.lightPalette?.canvas || createStarterPalette('light').canvas,
      surface: theme.lightPalette?.surface || createStarterPalette('light').surface,
      well: theme.lightPalette?.well || createStarterPalette('light').well,
      accent: theme.lightPalette?.accent || createStarterPalette('light').accent,
      textPrimary: theme.lightPalette?.textPrimary || createStarterPalette('light').textPrimary,
      outline: theme.lightPalette?.outline || createStarterPalette('light').outline,
      textMuted: null,
      border: null,
      income: null,
      expense: null,
      transfer: null,
      info: null
    };

    return {
      editingId: null,
      name: `Custom ${customThemes.length + 1}`,
      activeVariant: resolvedMode,
      dark: baseDark,
      light: baseLight
    };
  };

  const [draft, setDraft] = useState(createInitialDraft);
  const [livePreview, setLivePreview] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showImportBox, setShowImportBox] = useState(false);
  const [importText, setImportText] = useState('');

  useEffect(() => {
    if (studioView === 'builder' && livePreview) {
      onPreviewTheme({
        dark: draft.dark,
        light: draft.light,
        activeVariant: draft.activeVariant
      });
    } else {
      onPreviewTheme(null);
    }
  }, [studioView, livePreview, draft.dark, draft.light, draft.activeVariant, onPreviewTheme]);

  useEffect(() => () => onPreviewTheme(null), [onPreviewTheme]);

  const activeDraftPalette = draft[draft.activeVariant];
  const oppositeVariant = draft.activeVariant === 'dark' ? 'light' : 'dark';
  const activeDraftSynthesized = useMemo(() => synthesizeFullPalette(activeDraftPalette), [activeDraftPalette]);
  const darkSynthesized = useMemo(() => synthesizeFullPalette(draft.dark), [draft.dark]);
  const lightSynthesized = useMemo(() => synthesizeFullPalette(draft.light), [draft.light]);

  const contrastMetrics = useMemo(() => {
    const cardRatio = getContrastRatio(activeDraftPalette.textPrimary, activeDraftPalette.surface);
    const canvasRatio = getContrastRatio(activeDraftPalette.textPrimary, activeDraftPalette.canvas);
    const buttonRatio = getContrastRatio(activeDraftSynthesized.activeInk, activeDraftSynthesized.activeSurface);
    const darkReady = getContrastRatio(darkSynthesized.textPrimary, darkSynthesized.surface) >= 4.5;
    const lightReady = getContrastRatio(lightSynthesized.textPrimary, lightSynthesized.surface) >= 4.5;
    return {
      cardRatio,
      canvasRatio,
      buttonRatio,
      minTextRatio: Math.min(cardRatio, canvasRatio),
      needsFix: cardRatio < 4.5 || canvasRatio < 4.5,
      darkReady,
      lightReady
    };
  }, [activeDraftPalette, activeDraftSynthesized, darkSynthesized, lightSynthesized]);

  const copyPaletteClean = (p, fallbackMode) => {
    const base = createStarterPalette(fallbackMode);
    return {
      canvas: p?.canvas || base.canvas,
      surface: p?.surface || base.surface,
      well: p?.well || base.well,
      accent: p?.accent || base.accent,
      textPrimary: p?.textPrimary || base.textPrimary,
      outline: p?.outline || base.outline,
      textMuted: p?.textMuted || null,
      border: p?.border || null,
      income: p?.income || null,
      expense: p?.expense || null,
      transfer: p?.transfer || null,
      info: p?.info || null
    };
  };

  const openBuilderWith = ({ editingId = null, name, dark, light, activeVariant = resolvedMode }) => {
    playQuickChip();
    setDraft({
      editingId,
      name,
      activeVariant,
      dark: copyPaletteClean(dark, 'dark'),
      light: copyPaletteClean(light, 'light')
    });
    setLivePreview(true);
    setShowImportBox(false);
    setStudioView('builder');
    if (studioScrollRef.current) studioScrollRef.current.scrollTop = 0;
  };

  const handleStudioViewChange = (nextView) => {
    if (nextView === 'builder' && studioView !== 'builder') {
      setDraft(createInitialDraft());
      setShowImportBox(false);
    }
    setStudioView(nextView);
    if (studioScrollRef.current) studioScrollRef.current.scrollTop = 0;
  };

  const updateActivePaletteField = (key, value) => {
    setDraft((prev) => ({
      ...prev,
      [prev.activeVariant]: {
        ...prev[prev.activeVariant],
        [key]: value
      }
    }));
  };

  const handleSyncOppositeVariant = () => {
    playQuickChip();
    const targetMode = oppositeVariant;
    const derived = deriveOppositePalette(activeDraftPalette, targetMode);
    setDraft((prev) => ({
      ...prev,
      [targetMode]: derived
    }));
    showToast(`Generated ${targetMode === 'dark' ? 'Dark' : 'Light'} mode from ${draft.activeVariant === 'dark' ? 'Dark' : 'Light'}`);
  };

  const handleAutoFixContrast = () => {
    playQuickChip();
    const fixedOnSurface = ensureAccessibleColor(
      activeDraftPalette.textPrimary,
      activeDraftPalette.surface,
      4.8,
      '#111318',
      '#F7F8FA'
    );
    const fixedText =
      getContrastRatio(fixedOnSurface, activeDraftPalette.canvas) >= 4.8
        ? fixedOnSurface
        : ensureAccessibleColor(fixedOnSurface, activeDraftPalette.canvas, 4.8, '#111318', '#F7F8FA');

    updateActivePaletteField('textPrimary', fixedText);
    showToast('Adjusted text contrast for readability');
  };

  const handleSaveDraft = (asNew = false) => {
    const cleanName = draft.name.trim() || `Custom ${customThemes.length + 1}`;
    const targetId = asNew ? null : draft.editingId;
    const saved = onSaveCustomTheme(
      {
        id: targetId,
        name: cleanName,
        dark: draft.dark,
        light: draft.light
      },
      themeMode === 'system' ? 'system' : draft.activeVariant
    );
    onPreviewTheme(null);
    playSuccess('save');
    showToast(`Applied "${saved.name}"`);
    setDraft({
      editingId: saved.id,
      name: saved.name,
      activeVariant: draft.activeVariant,
      dark: { ...saved.dark },
      light: { ...saved.light }
    });
    setStudioView('gallery');
  };

  const handleExportJson = () => {
    const payload = JSON.stringify(
      { name: draft.name.trim() || 'Tolv Custom Theme', dark: draft.dark, light: draft.light },
      null,
      2
    );
    copyToClipboard(payload, 'themeJson');
  };

  const handleImportJson = () => {
    try {
      const parsed = JSON.parse(importText);
      const sanitized = sanitizeCustomTheme(parsed, customThemes.length + 1);
      if (!sanitized) throw new Error('Invalid theme object');
      playSuccess('save');
      setDraft((prev) => ({
        ...prev,
        name: sanitized.name,
        dark: sanitized.dark,
        light: sanitized.light
      }));
      setShowImportBox(false);
      setImportText('');
      showToast(`Loaded "${sanitized.name}" (Dark & Light) into editor`);
    } catch {
      playError();
      showToast('Invalid theme JSON. Check format and retry.');
    }
  };

  const showBuiltInSection = galleryFilter === 'all' || galleryFilter === 'curated';
  const showCustomSection = galleryFilter === 'all' || galleryFilter === 'custom';

  return (
    <div
      ref={studioScrollRef}
      className={`flex-1 min-h-0 custom-scroll -mx-4 px-4 pt-1 -mt-1 lg:-mx-5 lg:px-5 space-y-3 pb-[calc(96px+var(--v-dock-bottom,10px))] lg:pb-6 ${tabTransitionClass}`}
    >
      {/* Top Studio Bar */}
      <div className="space-y-2">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => {
                  onPreviewTheme(null);
                  onBackToSettings();
                }}
                aria-label="Back to Settings"
                className={`px-2.5 sm:px-3 py-1.5 rounded-full text-xs font-display font-bold flex items-center gap-1 shrink-0 tactile-press ${theme.pillIdle}`}
              >
                <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Settings</span>
              </button>
              <div className="min-w-0 lg:hidden">
                <h2 className={`text-sm font-display font-bold truncate ${theme.textPrimary}`}>Theme Studio</h2>
              </div>
            </div>

            <div className="flex items-center gap-1.5 min-w-0">
              {themeSyncStatus && (
                <span
                  title={
                    themeSyncStatus === 'synced'
                      ? 'Themes and preferences synced across devices'
                      : themeSyncStatus === 'syncing'
                      ? 'Syncing theme preferences to cloud'
                      : themeSyncStatus === 'offline'
                      ? 'Offline: changes queued locally'
                      : 'Saved on this device'
                  }
                  aria-label={
                    themeSyncStatus === 'synced'
                      ? 'Synced'
                      : themeSyncStatus === 'syncing'
                      ? 'Syncing'
                      : themeSyncStatus === 'offline'
                      ? 'Offline'
                      : 'Local'
                  }
                  className={`px-2 py-1 rounded-full text-[10px] font-display font-bold inline-flex items-center gap-1 shrink-0 ${theme.well} ${
                    themeSyncStatus === 'synced'
                      ? theme.incomeText
                      : themeSyncStatus === 'syncing'
                      ? theme.textAccent
                      : theme.textMuted
                  }`}
                >
                  {themeSyncStatus === 'synced' ? (
                    <>
                      <Cloud className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span className="hidden sm:inline">Synced</span>
                    </>
                  ) : themeSyncStatus === 'syncing' ? (
                    <>
                      <Cloud className="w-3 h-3 shrink-0 animate-pulse" aria-hidden="true" />
                      <span className="hidden sm:inline">Syncing…</span>
                    </>
                  ) : themeSyncStatus === 'offline' ? (
                    <>
                      <WifiOff className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span className="hidden sm:inline">Offline</span>
                    </>
                  ) : (
                    <>
                      <HardDrive className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span className="hidden sm:inline">Local</span>
                    </>
                  )}
                </span>
              )}
              <div
                className={`px-2 sm:px-2.5 py-1 rounded-full flex items-center gap-1.5 text-[11px] font-display font-bold min-w-0 max-w-[140px] sm:max-w-[240px] ${theme.well}`}
              >
                <span className="flex items-center -space-x-1 shrink-0" aria-hidden="true">
                  <span
                    className={`w-2.5 h-2.5 rounded-full border ${theme.badgeBorder}`}
                    style={{ backgroundColor: theme.canvasHex }}
                  />
                  <span
                    className={`w-2.5 h-2.5 rounded-full border ${theme.badgeBorder}`}
                    style={{ backgroundColor: theme.surfaceHex }}
                  />
                  <span
                    className={`w-2.5 h-2.5 rounded-full border ${theme.badgeBorder}`}
                    style={{ backgroundColor: theme.accentHex }}
                  />
                </span>
                <span className={`truncate ${theme.textPrimary}`}>{theme.displayName}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 shrink-0">
            {studioView === 'gallery' && (
              <SegmentedControl
                theme={theme}
                variant="compact"
                soundMode="chip"
                options={MODE_OPTIONS}
                value={themeMode}
                onChange={setThemeMode}
              />
            )}
            <div className="min-w-0 flex-1 md:flex-none md:w-[230px]">
              <SegmentedControl
                theme={theme}
                ariaLabel="Theme Studio view"
                options={STUDIO_VIEWS}
                value={studioView}
                onChange={handleStudioViewChange}
              />
            </div>
          </div>
        </div>
      </div>

      {/* GALLERY VIEW */}
      {studioView === 'gallery' && (
        <div key="themes-gallery" className="space-y-3.5 animate-tab">
          {onChangeSurfaceStyle && (
            <div className={`px-3 py-2 rounded-2xl flex items-center justify-between gap-2 ${theme.cardSubtle}`}>
              <div className="min-w-0">
                <p className={`text-xs font-display font-bold ${theme.textPrimary}`}>Surface Style</p>
                <p className={`text-[10.5px] font-medium truncate ${theme.textMuted}`}>
                  3D tactile depth or soft minimal elevation
                </p>
              </div>
              <SegmentedControl
                theme={theme}
                variant="compact"
                soundMode="chip"
                ariaLabel="Surface style"
                options={SURFACE_DEPTH_OPTIONS}
                value={surfaceStyle === 'soft' ? 'soft' : 'tactile'}
                onChange={onChangeSurfaceStyle}
              />
            </div>
          )}

          {/* Quick Filter & Dual-Mode Info Strip */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 overflow-x-auto touch-pan-x overscroll-x-contain no-scrollbar -mx-3 px-3 -mt-2 pt-2 -mb-3 pb-4">
              {GALLERY_FILTERS.map((filter) => (
                <SelectionChip
                  key={filter.id}
                  theme={theme}
                  active={galleryFilter === filter.id}
                  onClick={() => {
                    playQuickChip();
                    setGalleryFilter(filter.id);
                  }}
                >
                  {filter.label}
                  {filter.id === 'custom' && customThemes.length > 0 ? ` (${customThemes.length})` : ''}
                </SelectionChip>
              ))}
            </div>

            <span className={`text-[11px] font-semibold ${theme.textMuted}`}>
              Every theme includes both Dark &amp; Light modes
            </span>
          </div>

          {/* Custom Themes Section */}
          {showCustomSection && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5">
                <h3 className={`text-xs font-display font-bold uppercase tracking-wider ${theme.textSecondary}`}>
                  Your Custom Themes ({customThemes.length})
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    const pair = generateHarmoniousPalettePair();
                    openBuilderWith({
                      editingId: null,
                      name: `Custom ${customThemes.length + 1}`,
                      dark: pair.dark,
                      light: pair.light,
                      activeVariant: resolvedMode
                    });
                  }}
                  className={`text-[11px] font-display font-bold tactile-press ${theme.textAccent}`}
                >
                  + New Theme
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    const starterDark = createStarterPalette('dark');
                    const starterLight = createStarterPalette('light');
                    openBuilderWith({
                      editingId: null,
                      name: `Custom ${customThemes.length + 1}`,
                      dark: starterDark,
                      light: starterLight,
                      activeVariant: resolvedMode
                    });
                  }}
                  className={`p-4 rounded-3xl border border-dashed flex flex-col items-center justify-center text-center gap-2 min-h-[186px] cursor-pointer tactile-press ${theme.dashBorder} ${theme.textSecondary}`}
                >
                  <span
                    className={`w-10 h-10 rounded-2xl flex items-center justify-center text-lg font-display font-bold ${theme.accentBadge} ${theme.iconBadge}`}
                  >
                    +
                  </span>
                  <div>
                    <p className={`text-xs font-display font-bold ${theme.textPrimary}`}>Create Custom Theme</p>
                    <p className={`text-[11px] font-medium mt-0.5 ${theme.textMuted}`}>
                      Design your own Dark &amp; Light pair
                    </p>
                  </div>
                </button>

                {customThemes.map((item) => {
                  const familyId = `custom:${item.id}`;
                  const isFamilyActive = themePref === familyId;

                  return (
                    <div
                      key={item.id}
                      className={`p-3 rounded-3xl flex flex-col justify-between gap-2.5 transition-all ${
                        isFamilyActive ? `${theme.cardElevated} ${theme.cardSelectedBorder}` : theme.card
                      }`}
                    >
                      <div className="space-y-2.5">
                        <div className="grid grid-cols-2 gap-1.5">
                          <ThemeVariantTile
                            palette={item.dark}
                            modeLabel="Dark"
                            modeIcon={<Moon className="w-3 h-3 shrink-0" aria-hidden="true" />}
                            currencySymbol={homeCurrencySymbol}
                            isSelectedVariant={isFamilyActive && resolvedMode === 'dark'}
                            isSoft={surfaceStyle === 'soft'}
                            onClick={() => {
                              playQuickChip();
                              onSelectTheme(familyId, 'dark');
                            }}
                          />
                          <ThemeVariantTile
                            palette={item.light}
                            modeLabel="Light"
                            modeIcon={<Sun className="w-3 h-3 shrink-0" aria-hidden="true" />}
                            currencySymbol={homeCurrencySymbol}
                            isSelectedVariant={isFamilyActive && resolvedMode === 'light'}
                            isSoft={surfaceStyle === 'soft'}
                            onClick={() => {
                              playQuickChip();
                              onSelectTheme(familyId, 'light');
                            }}
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            playQuickChip();
                            onSelectTheme(familyId);
                          }}
                          className="w-full flex items-center justify-between gap-2 px-0.5 text-left cursor-pointer tactile-press"
                        >
                          <div className="min-w-0">
                            <p className={`text-xs font-display font-bold truncate ${theme.textPrimary}`}>{item.name}</p>
                            <p className={`text-[10.5px] font-medium ${theme.textMuted}`}>Custom · Dark &amp; Light</p>
                          </div>
                          {isFamilyActive && (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-display font-bold border shrink-0 ${theme.accentBadge} ${theme.badgeBorder}`}
                            >
                              {themeMode === 'system' ? 'Auto' : 'Active'}
                            </span>
                          )}
                        </button>
                      </div>

                      <div className={`pt-2 border-t border-dashed flex flex-wrap items-center justify-between gap-1.5 ${theme.divider}`}>
                        <button
                          type="button"
                          onClick={() =>
                            openBuilderWith({
                              editingId: item.id,
                              name: item.name,
                              dark: item.dark,
                              light: item.light,
                              activeVariant: resolvedMode
                            })
                          }
                          className={`flex-1 py-1.5 rounded-full text-[11px] font-display font-bold tactile-press ${theme.pillIdle}`}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            openBuilderWith({
                              editingId: null,
                              name: `${item.name} Copy`,
                              dark: item.dark,
                              light: item.light,
                              activeVariant: resolvedMode
                            })
                          }
                          className={`px-2.5 py-1.5 rounded-full text-[11px] font-display font-bold tactile-press ${theme.pillIdle}`}
                        >
                          Clone
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${item.name} theme`}
                          onClick={() => onDeleteCustomTheme(item.id)}
                          className={`min-w-[28px] h-7 px-2 rounded-full text-[10.5px] font-display font-bold flex items-center justify-center tactile-press ${
                            pendingDeleteId === item.id ? theme.dangerBtn : `${theme.textMuted} ${theme.expenseHoverText}`
                          }`}
                        >
                          {pendingDeleteId === item.id ? 'Confirm' : <X className="w-3.5 h-3.5" aria-hidden="true" />}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Built-in & Curated Dual-Mode Themes */}
          {showBuiltInSection && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5">
                <h3 className={`text-xs font-display font-bold uppercase tracking-wider ${theme.textSecondary}`}>
                  Theme Packs ({BUILT_IN_THEME_FAMILIES.length})
                </h3>
                <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${theme.textMuted}`}>
                  <span>Tap</span>
                  <Moon className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>or</span>
                  <Sun className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>for direct mode · Remix to edit</span>
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {BUILT_IN_THEME_FAMILIES.map((preset) => {
                  const isFamilyActive = themePref === preset.family;
                  const isSignature = Boolean(preset.isSignature);

                  return (
                    <div
                      key={preset.id}
                      className={`p-3 rounded-3xl flex flex-col justify-between gap-2.5 transition-all ${
                        isFamilyActive ? `${theme.cardElevated} ${theme.cardSelectedBorder}` : theme.card
                      }`}
                    >
                      <div className="space-y-2.5">
                        <div className="grid grid-cols-2 gap-1.5">
                          <ThemeVariantTile
                            palette={preset.dark}
                            modeLabel="Dark"
                            modeIcon={<Moon className="w-3 h-3 shrink-0" aria-hidden="true" />}
                            currencySymbol={homeCurrencySymbol}
                            isSignatureDark={isSignature}
                            isSelectedVariant={isFamilyActive && resolvedMode === 'dark'}
                            isSoft={surfaceStyle === 'soft'}
                            onClick={() => {
                              playQuickChip();
                              onSelectTheme(preset.family, 'dark');
                            }}
                          />
                          <ThemeVariantTile
                            palette={preset.light}
                            modeLabel="Light"
                            modeIcon={<Sun className="w-3 h-3 shrink-0" aria-hidden="true" />}
                            currencySymbol={homeCurrencySymbol}
                            isSignatureLight={isSignature}
                            isSelectedVariant={isFamilyActive && resolvedMode === 'light'}
                            isSoft={surfaceStyle === 'soft'}
                            onClick={() => {
                              playQuickChip();
                              onSelectTheme(preset.family, 'light');
                            }}
                          />
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            playQuickChip();
                            onSelectTheme(preset.family);
                          }}
                          className="w-full flex items-center justify-between gap-2 px-0.5 text-left cursor-pointer tactile-press"
                        >
                          <div className="min-w-0">
                            <p className={`text-xs font-display font-bold truncate ${theme.textPrimary}`}>{preset.name}</p>
                            <p className={`text-[10.5px] font-medium truncate ${theme.textMuted}`}>{preset.tagline}</p>
                          </div>
                          {isFamilyActive && (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-display font-bold border shrink-0 ${theme.accentBadge} ${theme.badgeBorder}`}
                            >
                              {themeMode === 'system' ? 'Auto' : resolvedMode === 'dark' ? 'Dark' : 'Light'}
                            </span>
                          )}
                        </button>
                      </div>

                      <div className={`pt-2 border-t border-dashed flex flex-wrap items-center justify-between gap-1.5 ${theme.divider}`}>
                        <button
                          type="button"
                          onClick={() => {
                            playQuickChip();
                            onSelectTheme(preset.family);
                          }}
                          className={`flex-1 py-1.5 rounded-full text-[11px] font-display font-bold tactile-press ${
                            isFamilyActive ? theme.pillActive : theme.pillIdle
                          }`}
                        >
                          {isFamilyActive ? 'Active Pack' : 'Use Pack'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            openBuilderWith({
                              editingId: null,
                              name: `${preset.name} Remix`,
                              dark: preset.dark,
                              light: preset.light,
                              activeVariant: resolvedMode
                            })
                          }
                          className={`px-3 py-1.5 rounded-full text-[11px] font-display font-bold tactile-press ${theme.pillIdle}`}
                        >
                          Remix
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* CUSTOM STUDIO VIEW */}
      {studioView === 'builder' && (
        <div key="themes-builder" className="animate-tab">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:gap-5 lg:items-start">
            {/* Left Column: Dual-Mode Preview & Contrast Health */}
            <div className="space-y-3 lg:col-span-5 [@media(min-width:1024px)_and_(min-height:820px)]:sticky [@media(min-width:1024px)_and_(min-height:820px)]:top-2">
              <div className={`p-4 rounded-3xl space-y-3 ${theme.card}`}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className={`text-xs font-display font-bold ${theme.textPrimary}`}>Live Theme Preview</h3>
                    <p className={`text-[10.5px] font-medium ${theme.textMuted}`}>
                      Editing {draft.activeVariant === 'dark' ? 'Dark' : 'Light'} variant of this pack
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-pressed={livePreview}
                    onClick={() => {
                      playQuickChip();
                      setLivePreview((prev) => !prev);
                    }}
                    className={`px-2.5 py-1 rounded-full text-[10.5px] font-display font-bold shrink-0 tactile-press ${
                      livePreview ? theme.pillActive : theme.pillIdle
                    }`}
                  >
                    {livePreview ? 'Live App: On' : 'Live App: Off'}
                  </button>
                </div>

                <SegmentedControl
                  theme={theme}
                  ariaLabel="Editing theme variant"
                  options={EDIT_VARIANT_OPTIONS}
                  value={draft.activeVariant}
                  onChange={(nextVariant) => setDraft((prev) => ({ ...prev, activeVariant: nextVariant }))}
                />

                <ThemeFullPreview
                  palette={activeDraftPalette}
                  currencySymbol={homeCurrencySymbol}
                  isSoft={surfaceStyle === 'soft'}
                />

                {/* Both Variants Quick Strip + Opposite Auto-Sync */}
                <div className="grid grid-cols-2 gap-2 pt-0.5">
                  <ThemeVariantTile
                    palette={draft.dark}
                    modeLabel="Dark"
                    modeIcon={<Moon className="w-3 h-3 shrink-0" aria-hidden="true" />}
                    currencySymbol={homeCurrencySymbol}
                    isSelectedVariant={draft.activeVariant === 'dark'}
                    isSoft={surfaceStyle === 'soft'}
                    onClick={() => {
                      playQuickChip();
                      setDraft((prev) => ({ ...prev, activeVariant: 'dark' }));
                    }}
                  />
                  <ThemeVariantTile
                    palette={draft.light}
                    modeLabel="Light"
                    modeIcon={<Sun className="w-3 h-3 shrink-0" aria-hidden="true" />}
                    currencySymbol={homeCurrencySymbol}
                    isSelectedVariant={draft.activeVariant === 'light'}
                    isSoft={surfaceStyle === 'soft'}
                    onClick={() => {
                      playQuickChip();
                      setDraft((prev) => ({ ...prev, activeVariant: 'light' }));
                    }}
                  />
                </div>

                {/* Quick Actions: Sync Opposite Mode + Surprise Pair */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={handleSyncOppositeVariant}
                    className={`flex-1 py-1.5 px-2.5 rounded-full text-[11px] font-display font-bold inline-flex items-center justify-center gap-1.5 tactile-press ${theme.pillIdle}`}
                  >
                    <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Sync {oppositeVariant === 'light' ? 'Light' : 'Dark'} from {draft.activeVariant === 'dark' ? 'Dark' : 'Light'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playSurprise();
                      const pair = generateHarmoniousPalettePair();
                      setDraft((prev) => ({ ...prev, dark: pair.dark, light: pair.light }));
                    }}
                    className={`px-3 py-1.5 rounded-full text-[11px] font-display font-bold inline-flex items-center gap-1.5 tactile-press ${theme.pillActive}`}
                  >
                    <Dices className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Surprise Pair</span>
                  </button>
                </div>
              </div>

              {/* WCAG Contrast Check Card */}
              <div className={`p-3.5 rounded-3xl space-y-2 ${theme.card}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-xs font-display font-bold ${theme.textPrimary}`}>
                    Readability ({draft.activeVariant === 'dark' ? 'Dark' : 'Light'})
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-display font-bold border ${theme.badgeBorder} ${
                      contrastMetrics.needsFix ? theme.transferBadge : theme.incomeBadge
                    }`}
                  >
                    {contrastMetrics.minTextRatio >= 7
                      ? `${contrastMetrics.minTextRatio.toFixed(1)}:1 AAA`
                      : contrastMetrics.minTextRatio >= 4.5
                      ? `${contrastMetrics.minTextRatio.toFixed(1)}:1 AA`
                      : `${contrastMetrics.minTextRatio.toFixed(1)}:1 Low`}
                  </span>
                </div>
                <div className={`grid grid-cols-3 gap-1.5 text-[10.5px] font-semibold tabular-nums ${theme.textMuted}`}>
                  <div className={`p-2 rounded-xl text-center ${theme.well}`}>
                    <span className="block text-[9.5px] uppercase">Card Text</span>
                    <strong className={`font-display ${theme.textPrimary}`}>
                      {contrastMetrics.cardRatio.toFixed(1)}:1
                    </strong>
                  </div>
                  <div className={`p-2 rounded-xl text-center ${theme.well}`}>
                    <span className="block text-[9.5px] uppercase">Bg Text</span>
                    <strong className={`font-display ${theme.textPrimary}`}>
                      {contrastMetrics.canvasRatio.toFixed(1)}:1
                    </strong>
                  </div>
                  <div className={`p-2 rounded-xl text-center ${theme.well}`}>
                    <span className="block text-[9.5px] uppercase">Pair Check</span>
                    <strong className={`inline-flex items-center justify-center gap-1 font-display ${contrastMetrics.darkReady && contrastMetrics.lightReady ? theme.incomeText : theme.transferText}`}>
                      {contrastMetrics.darkReady && contrastMetrics.lightReady ? (
                        <>
                          <Check className="w-3 h-3 shrink-0" aria-hidden="true" />
                          <span>Pair OK</span>
                        </>
                      ) : (
                        'Review'
                      )}
                    </strong>
                  </div>
                </div>
                {contrastMetrics.needsFix && (
                  <button
                    type="button"
                    onClick={handleAutoFixContrast}
                    className={`w-full py-2 rounded-full text-xs font-display font-bold tactile-press ${theme.primaryBtnTransfer}`}
                  >
                    Auto-Fix Text Contrast
                  </button>
                )}
              </div>
            </div>

            {/* Right Column: Name, Color Slots, Advanced, Save */}
            <div className="space-y-3 lg:col-span-7">
              <div className={`p-4 rounded-3xl space-y-3 ${theme.card}`}>
                <div className="space-y-1">
                  <label
                    htmlFor="custom-theme-name"
                    className={`text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}
                  >
                    Theme Pack Name
                  </label>
                  <input
                    id="custom-theme-name"
                    type="text"
                    maxLength={32}
                    placeholder="e.g. Espresso"
                    value={draft.name}
                    onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                    className={`w-full rounded-2xl px-3.5 py-2.5 text-[16px] md:text-xs leading-snug font-display font-bold focus:outline-none ${theme.input}`}
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <p className={`inline-flex items-center gap-1.5 text-[11px] font-display font-bold uppercase tracking-wide ${theme.textMuted}`}>
                      {draft.activeVariant === 'dark' ? (
                        <>
                          <Moon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Dark Mode Colors</span>
                        </>
                      ) : (
                        <>
                          <Sun className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Light Mode Colors</span>
                        </>
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        playQuickChip();
                        const resetBase = createStarterPalette(draft.activeVariant);
                        setDraft((prev) => ({ ...prev, [prev.activeVariant]: resetBase }));
                      }}
                      className={`text-[10.5px] font-display font-bold tactile-press ${theme.textSecondary}`}
                    >
                      Reset {draft.activeVariant === 'dark' ? 'Dark' : 'Light'}
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-2">
                    {PRIMARY_COLOR_FIELDS.map((field) => (
                      <ColorSlotInput
                        key={`${draft.activeVariant}-${field.key}`}
                        theme={theme}
                        label={field.label}
                        hint={field.hint}
                        value={activeDraftPalette[field.key]}
                        autoValue={activeDraftSynthesized[field.key]}
                        onChange={(hex) => updateActivePaletteField(field.key, hex)}
                      />
                    ))}
                  </div>
                </div>

                <div className={`pt-2 border-t border-dashed space-y-2.5 ${theme.divider}`}>
                  <button
                    type="button"
                    aria-expanded={showAdvanced}
                    onClick={() => {
                      playQuickChip();
                      setShowAdvanced((prev) => !prev);
                    }}
                    className={`w-full py-2 px-3 rounded-2xl flex items-center justify-between text-xs font-display font-bold tactile-press ${theme.pillIdle}`}
                  >
                    <span>Semantic &amp; Fine-Tune Colors</span>
                    <span className="inline-flex items-center gap-1">
                      {showAdvanced ? (
                        <>
                          <ChevronUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Hide</span>
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>Customize</span>
                        </>
                      )}
                    </span>
                  </button>

                  {showAdvanced && (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-2 animate-tab">
                      {ADVANCED_COLOR_FIELDS.map((field) => (
                        <ColorSlotInput
                          key={`${draft.activeVariant}-${field.key}`}
                          theme={theme}
                          label={field.label}
                          hint={field.hint}
                          isOptional
                          value={activeDraftPalette[field.key]}
                          autoValue={activeDraftSynthesized[field.key]}
                          onChange={(hex) => updateActivePaletteField(field.key, hex)}
                          onReset={() => updateActivePaletteField(field.key, null)}
                        />
                      ))}
                    </div>
                  )}
                </div>

                {/* Export / Import Utility */}
                <div className={`pt-2 border-t border-dashed space-y-2 ${theme.divider}`}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className={`text-[11px] font-display font-bold ${theme.textMuted}`}>
                      Share or Import Dual-Mode JSON
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleExportJson}
                        className={`px-3 py-1 rounded-full text-[11px] font-display font-bold tactile-press ${theme.pillIdle}`}
                      >
                        Copy JSON
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          playQuickChip();
                          setShowImportBox((prev) => !prev);
                        }}
                        className={`px-3 py-1 rounded-full text-[11px] font-display font-bold tactile-press ${theme.pillIdle}`}
                      >
                        {showImportBox ? 'Close Import' : 'Import JSON'}
                      </button>
                    </div>
                  </div>

                  {showImportBox && (
                    <div className="space-y-2 animate-tab">
                      <textarea
                        rows={3}
                        aria-label="Paste theme JSON"
                        placeholder='{"name":"My Theme","dark":{...},"light":{...}}'
                        value={importText}
                        onChange={(e) => setImportText(e.target.value)}
                        className={`w-full rounded-2xl p-3 text-[16px] md:text-xs font-mono focus:outline-none ${theme.input}`}
                      />
                      <button
                        type="button"
                        disabled={!importText.trim()}
                        onClick={handleImportJson}
                        className={`w-full py-2 rounded-full text-xs font-display font-bold tactile-press ${
                          importText.trim() ? theme.pillActive : theme.ctaIdle
                        }`}
                      >
                        Load Imported Theme
                      </button>
                    </div>
                  )}
                </div>

                {/* Save / Cancel Action Bar */}
                <div className={`pt-2 border-t border-dashed flex items-center gap-2 flex-wrap ${theme.divider}`}>
                  <button
                    type="button"
                    onClick={() => {
                      playQuickChip();
                      onPreviewTheme(null);
                      setStudioView('gallery');
                    }}
                    className={`px-4 py-3 rounded-full text-xs font-display font-bold tactile-press ${theme.pillIdle}`}
                  >
                    Cancel
                  </button>
                  {draft.editingId && (
                    <button
                      type="button"
                      onClick={() => handleSaveDraft(true)}
                      className={`px-4 py-3 rounded-full text-xs font-display font-bold tactile-press ${theme.pillIdle}`}
                    >
                      Save as Copy
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleSaveDraft(false)}
                    className={`flex-1 min-w-[140px] py-3 px-4 rounded-full text-xs font-display font-bold tactile-press ${theme.primaryBtnExpense}`}
                  >
                    {draft.editingId ? 'Save & Apply Pack' : 'Create & Apply Pack'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
