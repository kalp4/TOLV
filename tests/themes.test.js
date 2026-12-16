import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILT_IN_THEME_FAMILIES,
  CURATED_THEMES,
  CUSTOM_THEMES_KEY,
  SURFACE_STYLE_KEY,
  THEME_KEY,
  THEME_MODE_KEY,
  THEME_UPDATED_AT_KEY,
  buildCloudThemePayload,
  buildCssVarsForPalette,
  createStarterPalette,
  deriveOppositePalette,
  ensureAccessibleColor,
  generateHarmoniousPalettePair,
  getContrastInkColor,
  getContrastRatio,
  getThemeTokens,
  isColorDark,
  loadCustomThemes,
  loadInitialThemePreferences,
  mergeCloudThemePayload,
  normalizeHex,
  normalizeSurfaceStyle,
  resolveThemeDefinition,
  sanitizeCustomTheme,
  saveCustomThemes,
  synthesizeFullPalette
} from '../src/themes.js';

function withMockLocalStorage(fn) {
  const prev = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
  return Promise.resolve()
    .then(() => fn(store))
    .finally(() => {
      globalThis.localStorage = prev;
    });
}

test('all 13 built-in theme families provide both dark and light modes meeting WCAG AA contrast', () => {
  assert.equal(BUILT_IN_THEME_FAMILIES.length, 13, 'Expected 13 dual-mode theme families');
  assert.equal(CURATED_THEMES.length, 12, 'Expected 12 curated theme families');

  const uniqueNames = new Set(BUILT_IN_THEME_FAMILIES.map((f) => f.name?.trim()).filter(Boolean));
  assert.equal(uniqueNames.size, BUILT_IN_THEME_FAMILIES.length, 'Built-in theme names must be unique and non-empty');
  assert.equal(resolveThemeDefinition('preset:arctic-indigo', 'light', false, []).name, 'Indigo');
  assert.equal(resolveThemeDefinition('default', 'dark', true, []).name, 'Paper & Ink');
  assert.equal(resolveThemeDefinition('preset:electric-lime', 'dark', true, []).name, 'Lime');
  assert.equal(resolveThemeDefinition('preset:swiss-mono', 'dark', true, []).id, 'default');

  for (const family of BUILT_IN_THEME_FAMILIES) {
    assert.ok(family.tagline && family.tagline.trim().length > 0, `${family.name}: must include a tagline`);
    assert.ok(family.dark && family.light, `${family.name}: must define both dark and light palettes`);
    const isSig = Boolean(family.isSignature);

    for (const [modeName, rawPalette] of [
      ['dark', family.dark],
      ['light', family.light]
    ]) {
      const p = synthesizeFullPalette(rawPalette, {
        isSignatureDark: isSig && modeName === 'dark',
        isSignatureLight: isSig && modeName === 'light'
      });

      assert.equal(p.isDark, modeName === 'dark', `${family.name} (${modeName}): polarity mismatch`);
      assert.ok(
        getContrastRatio(p.textPrimary, p.surface) >= 4.5,
        `${family.name} (${modeName}): textPrimary on surface failed AA`
      );
      assert.ok(
        getContrastRatio(p.textPrimary, p.canvas) >= 4.5,
        `${family.name} (${modeName}): textPrimary on canvas failed AA`
      );
      assert.ok(
        getContrastRatio(p.textAccent, p.surface) >= 4.5,
        `${family.name} (${modeName}): textAccent on surface failed AA`
      );
      assert.ok(
        getContrastRatio(p.activeInk, p.activeSurface) >= 4.5,
        `${family.name} (${modeName}): activeInk on activeSurface failed AA`
      );
      assert.ok(
        getContrastRatio(p.expenseText, p.surface) >= 4.5,
        `${family.name} (${modeName}): expenseText on surface failed AA`
      );
      assert.ok(
        getContrastRatio(p.incomeText, p.surface) >= 4.5,
        `${family.name} (${modeName}): incomeText on surface failed AA`
      );
      assert.ok(
        getContrastRatio(p.transferText, p.surface) >= 4.5,
        `${family.name} (${modeName}): transferText on surface failed AA`
      );
      assert.ok(
        getContrastRatio(p.infoText, p.surface) >= 4.5,
        `${family.name} (${modeName}): infoText on surface failed AA`
      );
    }
  }
});

test('synthesizeFullPalette rescues low-contrast custom text and accent colors automatically', () => {
  const lightResult = synthesizeFullPalette({
    canvas: '#FFFFFF',
    surface: '#FFFFFF',
    well: '#F1F5F9',
    accent: '#2DD4BF',
    textPrimary: '#FFFFFF',
    outline: '#0F172A'
  });

  assert.equal(lightResult.isDark, false);
  assert.ok(getContrastRatio(lightResult.textPrimary, lightResult.surface) >= 4.5);
  assert.ok(getContrastRatio(lightResult.textAccent, lightResult.surface) >= 4.5);
  assert.ok(getContrastRatio(lightResult.activeInk, lightResult.activeSurface) >= 4.5);

  const darkResult = synthesizeFullPalette({
    canvas: '#0A0B10',
    surface: '#141722',
    well: '#0E1018',
    accent: '#1E3A8A',
    textPrimary: '#000000',
    outline: '#050608'
  });

  assert.equal(darkResult.isDark, true);
  assert.ok(getContrastRatio(darkResult.textPrimary, darkResult.surface) >= 4.5);
  assert.ok(getContrastRatio(darkResult.textAccent, darkResult.surface) >= 4.5);
  assert.ok(getContrastRatio(darkResult.activeInk, darkResult.activeSurface) >= 4.5);
});

test('resolveThemeDefinition resolves dual-mode families across system, dark, light, custom, and legacy aliases', () => {
  const customList = [
    sanitizeCustomTheme({
      id: 'custom-mint',
      name: 'Mint Pulse',
      dark: createStarterPalette('dark'),
      light: createStarterPalette('light')
    })
  ];

  // Preset family respects dark, light, and system Auto switching
  const catDark = resolveThemeDefinition('preset:ultra-violet', 'dark', false, customList);
  assert.equal(catDark.id, 'ultra-violet');
  assert.equal(catDark.palette.isDark, true);

  const catLight = resolveThemeDefinition('preset:ultra-violet', 'light', true, customList);
  assert.equal(catLight.id, 'ultra-violet');
  assert.equal(catLight.palette.isDark, false);

  const catAutoLight = resolveThemeDefinition('preset:ultra-violet', 'system', false, customList);
  assert.equal(catAutoLight.resolvedMode, 'light');
  assert.equal(catAutoLight.palette.isDark, false);

  // Legacy preset IDs map cleanly to the updated theme packs
  const legacyIndigo = resolveThemeDefinition('preset:midnight-indigo', 'dark', true, customList);
  assert.equal(legacyIndigo.id, 'hyper-cobalt');

  // Custom family resolves both dark and light modes
  const customDark = resolveThemeDefinition('custom:custom-mint', 'dark', false, customList);
  assert.equal(customDark.name, 'Mint Pulse');
  assert.equal(customDark.isCustom, true);
  assert.equal(customDark.palette.isDark, true);

  const customLight = resolveThemeDefinition('custom:custom-mint', 'light', true, customList);
  assert.equal(customLight.name, 'Mint Pulse');
  assert.equal(customLight.palette.isDark, false);

  // Fallback on missing custom ID
  const missing = resolveThemeDefinition('custom:missing-id', 'light', true, customList);
  assert.equal(missing.id, 'default');
  assert.equal(missing.palette.isDark, false);
});

test('loadInitialThemePreferences migrates legacy storage keys into family + mode seamlessly', async () => {
  await withMockLocalStorage((store) => {
    store.set(THEME_KEY, 'preset:warm-sand');
    assert.deepEqual(loadInitialThemePreferences([]), { family: 'preset:golden-noir', mode: 'light' });

    store.set(THEME_KEY, 'system');
    assert.deepEqual(loadInitialThemePreferences([]), { family: 'default', mode: 'system' });

    store.set(THEME_KEY, 'preset:hot-magenta');
    store.set(THEME_MODE_KEY, 'light');
    assert.deepEqual(loadInitialThemePreferences([]), { family: 'preset:hot-magenta', mode: 'light' });
  });
});

test('custom theme persistence migrates legacy single-palette entries and round-trips dual-mode packs', async () => {
  await withMockLocalStorage((store) => {
    const saved = saveCustomThemes([
      {
        id: 'custom-legacy',
        name: '  Ocean Legacy  ',
        palette: {
          canvas: '081418',
          surface: '#0f2229',
          well: '#0b1a20',
          accent: '#2dd4bf',
          textPrimary: '#f0fdfa',
          outline: '#040b0e'
        }
      },
      null
    ]);

    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, 'Ocean Legacy');
    assert.equal(saved[0].dark.canvas, '#081418');
    assert.equal(isColorDark(saved[0].light.canvas), false);
    assert.ok(store.has(CUSTOM_THEMES_KEY));

    const loaded = loadCustomThemes();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].dark.accent, '#2DD4BF');
    assert.equal(isColorDark(loaded[0].light.canvas), false);
  });
});

test('deriveOppositePalette and generateHarmoniousPalettePair always produce accessible dual-mode pairs', () => {
  const derivedLight = deriveOppositePalette(
    {
      canvas: '#120B1E',
      surface: '#1C1230',
      well: '#160D24',
      accent: '#C084FC',
      textPrimary: '#FAF5FF',
      outline: '#07040C'
    },
    'light'
  );
  assert.equal(isColorDark(derivedLight.canvas), false);
  const synthLight = synthesizeFullPalette(derivedLight);
  assert.ok(getContrastRatio(synthLight.textPrimary, synthLight.surface) >= 4.5);
  assert.ok(getContrastRatio(synthLight.activeInk, synthLight.activeSurface) >= 4.5);

  const darkCanvases = new Set();
  const darkSurfaces = new Set();
  const lightCanvases = new Set();
  const lightSurfaces = new Set();
  const lightOutlines = new Set();
  let previousSerialized = '';

  for (let i = 0; i < 40; i++) {
    const pair = generateHarmoniousPalettePair();
    const serialized = JSON.stringify(pair);
    assert.notEqual(serialized, previousSerialized, 'Consecutive Surprise Pair rolls must differ');
    previousSerialized = serialized;

    darkCanvases.add(pair.dark.canvas);
    darkSurfaces.add(pair.dark.surface);
    lightCanvases.add(pair.light.canvas);
    lightSurfaces.add(pair.light.surface);
    lightOutlines.add(pair.light.outline);

    assert.equal(isColorDark(pair.dark.canvas), true);
    assert.equal(isColorDark(pair.dark.surface), true);
    assert.equal(isColorDark(pair.light.canvas), false);
    assert.equal(isColorDark(pair.light.surface), false);

    assert.ok(getContrastRatio(pair.dark.textPrimary, pair.dark.surface) >= 4.5);
    assert.ok(getContrastRatio(pair.dark.textPrimary, pair.dark.canvas) >= 4.5);
    assert.ok(getContrastRatio(pair.light.textPrimary, pair.light.surface) >= 4.5);
    assert.ok(getContrastRatio(pair.light.textPrimary, pair.light.canvas) >= 4.5);

    const d = synthesizeFullPalette(pair.dark);
    const l = synthesizeFullPalette(pair.light);
    assert.equal(d.isDark, true);
    assert.equal(l.isDark, false);
    assert.ok(getContrastRatio(d.textPrimary, d.surface) >= 4.5);
    assert.ok(getContrastRatio(l.textPrimary, l.surface) >= 4.5);
    assert.ok(getContrastRatio(d.activeInk, d.activeSurface) >= 4.5);
    assert.ok(getContrastRatio(l.activeInk, l.activeSurface) >= 4.5);
  }

  assert.ok(darkCanvases.size >= 15, `Expected diverse dark canvases, got ${darkCanvases.size}`);
  assert.ok(darkSurfaces.size >= 15, `Expected diverse dark surfaces, got ${darkSurfaces.size}`);
  assert.ok(lightCanvases.size >= 15, `Expected diverse light canvases, got ${lightCanvases.size}`);
  assert.ok(lightSurfaces.size >= 10, `Expected diverse light surfaces beyond #FFFFFF, got ${lightSurfaces.size}`);
  assert.ok(lightOutlines.size >= 10, `Expected diverse light outlines, got ${lightOutlines.size}`);
});

test('getThemeTokens and buildCssVarsForPalette expose full semantic CSS vars and token classes', () => {
  const darkTokens = getThemeTokens(true);
  const lightTokens = getThemeTokens(false);
  const presetTokens = getThemeTokens(resolveThemeDefinition('preset:ultra-violet', 'light', false, []));

  assert.equal(darkTokens.isDark, true);
  assert.equal(lightTokens.isDark, false);
  assert.equal(presetTokens.id, 'ultra-violet');
  assert.equal(presetTokens.isDark, false);
  assert.equal(presetTokens.accentHex, '#6D28D9');

  for (const tokens of [darkTokens, lightTokens, presetTokens]) {
    for (const key of [
      'bg',
      'card',
      'heroCard',
      'heroCardExpense',
      'heroCardIncome',
      'heroCardTransfer',
      'pillIdle',
      'pillActive',
      'primaryBtnExpense',
      'spinnerBorder',
      'dockBar',
      'dockLens',
      'accentRgb',
      'lensBgHex'
    ]) {
      assert.ok(tokens[key], `Missing token property ${key}`);
    }
  }

  const darkVars = buildCssVarsForPalette(darkTokens.palette);
  const lightVars = buildCssVarsForPalette(lightTokens.palette);
  assert.equal(darkVars['--v-canvas'], '#111215');
  assert.equal(lightVars['--v-canvas'], '#F3F3F1');
  assert.equal(darkVars['--v-expense-text'], '#FB718E');
  assert.equal(lightVars['--v-expense-text'], '#C4183B');
  assert.ok(darkVars['--v-income-text'] && lightVars['--v-income-text']);
  assert.ok(darkVars['--v-transfer-text'] && lightVars['--v-transfer-text']);
  assert.ok(darkVars['--v-info-text'] && lightVars['--v-info-text']);
  assert.ok(darkVars['--v-soft-card-shadow'] && lightVars['--v-soft-card-shadow']);
  assert.ok(darkVars['--v-soft-numpad-border'] && lightVars['--v-soft-numpad-border']);

  const vars = buildCssVarsForPalette(presetTokens.palette);
  assert.equal(vars['--v-canvas'], '#F3EEFF');
  assert.equal(vars['--v-accent'], '#6D28D9');
  assert.equal(vars['--v-accent-rgb'], '109, 40, 217');
});

test('hex helpers and contrast ink behave reliably', () => {
  assert.equal(normalizeHex('abc'), '#AABBCC');
  assert.equal(normalizeHex('invalid', '#123'), '#112233');
  assert.equal(isColorDark('#090A0E'), true);
  assert.equal(isColorDark('#F4F2EC'), false);
  assert.equal(getContrastInkColor('#FFFFFF', false), '#111318');
  assert.equal(getContrastInkColor('#090A0E', true), '#FFFFFF');
  assert.ok(getContrastRatio(ensureAccessibleColor('#2DD4BF', '#FFFFFF', 4.5), '#FFFFFF') >= 4.5);
});

test('cloud theme payload builder and merge logic reconcile cross-device preferences safely', () => {
  const starterDark = createStarterPalette('dark');
  const starterLight = createStarterPalette('light');
  const customA = sanitizeCustomTheme({
    id: 'custom-a',
    name: 'Nordic Slate',
    updatedAt: '2026-10-01T10:00:00.000Z',
    dark: starterDark,
    light: starterLight
  });
  const customB = sanitizeCustomTheme({
    id: 'custom-b',
    name: 'Matcha Tea',
    updatedAt: '2026-10-02T12:00:00.000Z',
    dark: starterDark,
    light: starterLight
  });

  const remotePayload = buildCloudThemePayload({
    family: `custom:${customB.id}`,
    mode: 'light',
    surfaceStyle: 'soft',
    customThemes: [customB],
    updatedAt: '2026-10-03T08:00:00.000Z'
  });

  assert.equal(remotePayload.v, 1);
  assert.equal(remotePayload.surfaceStyle, 'soft');
  assert.ok(SURFACE_STYLE_KEY && THEME_UPDATED_AT_KEY);

  // Remote is newer -> remote prefs win while merging custom packs from both devices
  const mergedRemoteWins = mergeCloudThemePayload(
    {
      family: 'default',
      mode: 'dark',
      surfaceStyle: 'tactile',
      customThemes: [customA],
      updatedAt: '2026-10-02T08:00:00.000Z'
    },
    remotePayload
  );

  assert.equal(mergedRemoteWins.changed, true);
  assert.equal(mergedRemoteWins.needsPush, false);
  assert.equal(mergedRemoteWins.family, `custom:${customB.id}`);
  assert.equal(mergedRemoteWins.mode, 'light');
  assert.equal(mergedRemoteWins.surfaceStyle, 'soft');
  assert.equal(mergedRemoteWins.customThemes.length, 2);

  // Local is newer -> local prefs win and needsPush is flagged
  const mergedLocalWins = mergeCloudThemePayload(
    {
      family: 'preset:hot-magenta',
      mode: 'system',
      surfaceStyle: 'tactile',
      customThemes: [customA],
      updatedAt: '2026-10-05T09:00:00.000Z'
    },
    remotePayload
  );

  assert.equal(mergedLocalWins.family, 'preset:hot-magenta');
  assert.equal(mergedLocalWins.mode, 'system');
  assert.equal(mergedLocalWins.surfaceStyle, 'tactile');
  assert.equal(mergedLocalWins.needsPush, true);
  assert.equal(mergedLocalWins.customThemes.length, 2);

  // Surface style normalizes strictly between 'tactile' (default) and 'soft'; legacy 'flat' falls back to 'tactile'
  assert.equal(normalizeSurfaceStyle(undefined), 'tactile');
  assert.equal(normalizeSurfaceStyle('tactile'), 'tactile');
  assert.equal(normalizeSurfaceStyle('soft'), 'soft');
  assert.equal(normalizeSurfaceStyle('flat'), 'tactile');
  assert.equal(
    mergeCloudThemePayload(
      { family: 'default', mode: 'dark', surfaceStyle: 'tactile', customThemes: [], updatedAt: '2026-10-01T00:00:00.000Z' },
      { ...remotePayload, surfaceStyle: 'flat' }
    ).surfaceStyle,
    'tactile'
  );
  assert.equal(buildCloudThemePayload().surfaceStyle, 'tactile');

  // Missing selected custom theme in remote falls back cleanly to default
  const mergedDangling = mergeCloudThemePayload(
    {
      family: 'default',
      mode: 'dark',
      surfaceStyle: 'tactile',
      customThemes: [],
      updatedAt: '2026-10-01T00:00:00.000Z'
    },
    {
      ...remotePayload,
      family: 'custom:deleted-pack',
      customThemes: []
    }
  );
  assert.equal(mergedDangling.family, 'default');
});