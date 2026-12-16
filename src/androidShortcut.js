export const HTTP_SHORTCUTS_PLAY_URL =
  'https://play.google.com/store/apps/details?id=ch.rmy.android.http_shortcuts';

const QUICK_LAUNCH_KEYS = ['quickAdd', 'type', 'split', 'amount', 'note'];
const VALID_ENTRY_TYPES = new Set(['expense', 'income', 'transfer']);
const MAX_QUICK_LAUNCH_AMOUNT = 99999999.99;
const MAX_QUICK_LAUNCH_NOTE_LEN = 80;

const HTTP_SHORTCUTS_CATEGORY_ID = '7d4b3f1a-8c2d-4e9b-a102-112233445566';
const HTTP_SHORTCUTS_ENTRY_ID = '8e5c4a2b-9d3e-4f0c-b213-665544332211';

function stripEndpointQuery(endpointUrl) {
  return String(endpointUrl || '').split('?')[0].trim();
}

/**
 * Detects whether the current runtime user-agent is Android.
 * Falls back to `'ios'` on non-browser or non-Android platforms.
 */
export function detectShortcutPlatform() {
  if (typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent || '')) {
    return 'android';
  }
  return 'ios';
}

/**
 * Parses recognized PWA quick-launch query parameters (`quickAdd`, `type`, `split`, `amount`, `note`).
 * Returns `null` when none of those keys are present.
 */
export function parseQuickLaunchParams(search = '') {
  const params = new URLSearchParams(String(search || ''));
  if (!QUICK_LAUNCH_KEYS.some((key) => params.has(key))) {
    return null;
  }

  const rawType = (params.get('type') || '').trim().toLowerCase();
  const parsedType = VALID_ENTRY_TYPES.has(rawType) ? rawType : null;

  const rawSplit = (params.get('split') || '').trim().toLowerCase();
  const splitEnabled = rawSplit === '1' || rawSplit === 'true';

  const rawAmount = (params.get('amount') || '').replace(/,/g, '').trim();
  let amountStr = null;
  if (rawAmount) {
    const parsedAmount = Number(rawAmount);
    if (Number.isFinite(parsedAmount) && parsedAmount > 0 && parsedAmount <= MAX_QUICK_LAUNCH_AMOUNT) {
      amountStr = String(parsedAmount);
    }
  }

  const rawNote = (params.get('note') || '').trim().slice(0, MAX_QUICK_LAUNCH_NOTE_LEN);
  const note = rawNote || null;

  return {
    entryType: parsedType || (splitEnabled ? 'expense' : null),
    splitEnabled,
    amountStr,
    note
  };
}

/**
 * Removes consumed quick-launch query keys from the current URL while preserving
 * OAuth callback parameters (`code`, `error`, `error_description`) and hash fragments.
 */
export function stripQuickLaunchParamsFromUrl() {
  if (typeof window === 'undefined' || !window.location?.href || !window.history?.replaceState) {
    return false;
  }
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const key of QUICK_LAUNCH_KEYS) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    if (!changed) return false;
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
    return true;
  } catch {
    return false;
  }
}

function buildHttpShortcutsPrepareScript(cleanEndpoint, cleanToken) {
  return [
    `var ENDPOINT = ${JSON.stringify(cleanEndpoint)};`,
    `var TOKEN = ${JSON.stringify(cleanToken)};`,
    '',
    'var metaRes = sendHttpRequest(ENDPOINT, {',
    '  method: "GET",',
    '  headers: {',
    '    "X-Shortcut-Token": TOKEN',
    '  }',
    '});',
    'if (!metaRes || metaRes.status !== "success" || !metaRes.response || !metaRes.response.body) {',
    '  var metaErr = (metaRes && (metaRes.networkError || (metaRes.response && (metaRes.response.body || (metaRes.response.statusCode ? "HTTP " + metaRes.response.statusCode : ""))))) || "Unable to reach Tolv.";',
    '  showDialog(String(metaErr), "Tolv Connection Error");',
    '  abort();',
    '}',
    '',
    'var meta;',
    'try {',
    '  meta = JSON.parse(metaRes.response.body);',
    '} catch (err) {',
    '  showDialog("Invalid response from Tolv.", "Tolv Connection Error");',
    '  abort();',
    '}',
    'if (!meta || meta.error) {',
    '  showDialog(String((meta && meta.error) || "Unable to load Tolv metadata."), "Tolv Connection Error");',
    '  abort();',
    '}',
    '',
    'var types = (Array.isArray(meta.types) && meta.types.length > 0) ? meta.types : ["Expense", "Income"];',
    'var chosenType = showSelection(types, "Transaction Type");',
    'if (chosenType === null) {',
    '  abort();',
    '}',
    '',
    'var amount = promptNumber("Amount (" + chosenType + ")");',
    'if (amount === null || isNaN(amount) || Number(amount) <= 0) {',
    '  abort();',
    '}',
    '',
    'var wallets = Array.isArray(meta.wallets) ? meta.wallets : [];',
    'var chosenWallet = "";',
    'if (wallets.length === 1) {',
    '  chosenWallet = wallets[0];',
    '} else if (wallets.length > 1) {',
    '  chosenWallet = showSelection(wallets, "Select Wallet");',
    '  if (chosenWallet === null) {',
    '    abort();',
    '  }',
    '}',
    '',
    'var typedCategories = (Array.isArray(meta[chosenType]) && meta[chosenType].length > 0)',
    '  ? meta[chosenType]',
    '  : (Array.isArray(meta.categories) ? meta.categories : []);',
    'var chosenCategory = "";',
    'if (typedCategories.length > 0) {',
    '  chosenCategory = showSelection(typedCategories, "Select Category");',
    '  if (chosenCategory === null) {',
    '    abort();',
    '  }',
    '}',
    '',
    'var note = prompt("Note (optional)", "");',
    'if (note === null) {',
    '  abort();',
    '}',
    '',
    'var postRes = sendHttpRequest(ENDPOINT, {',
    '  method: "POST",',
    '  headers: {',
    '    "Content-Type": "application/json",',
    '    "X-Shortcut-Token": TOKEN',
    '  },',
    '  body: JSON.stringify({',
    '    amount: Number(amount),',
    '    type: String(chosenType).toLowerCase(),',
    '    wallet: chosenWallet,',
    '    category: chosenCategory,',
    '    note: String(note || "").trim()',
    '  })',
    '});',
    '',
    'if (postRes && postRes.status === "success") {',
    '  vibrate("click");',
    '  showToast((postRes.response && postRes.response.body) || "Logged to Tolv");',
    '} else {',
    '  var errMsg = (postRes && (postRes.networkError || (postRes.response && (postRes.response.body || (postRes.response.statusCode ? "HTTP " + postRes.response.statusCode : ""))))) || "Unable to log transaction.";',
    '  showDialog(String(errMsg), "Tolv Error");',
    '}'
  ].join('\n');
}

/**
 * Builds an importable HTTP Shortcuts JSON configuration (compatibilityVersion 71)
 * using strict `X-Shortcut-Token` header auth and stripping any query string from `endpointUrl`.
 */
export function buildHttpShortcutsConfig({ endpointUrl, token } = {}) {
  const cleanEndpoint = stripEndpointQuery(endpointUrl);
  const cleanToken = String(token || '').trim();

  return {
    compatibilityVersion: 71,
    version: 71,
    categories: [
      {
        id: HTTP_SHORTCUTS_CATEGORY_ID,
        name: 'Tolv',
        shortcuts: [
          {
            id: HTTP_SHORTCUTS_ENTRY_ID,
            name: 'Tolv Quick Log',
            description: 'Log an expense or income directly to Tolv.',
            executionType: 'scripting',
            iconName: 'flat_color_wallet',
            codeOnPrepare: buildHttpShortcutsPrepareScript(cleanEndpoint, cleanToken)
          }
        ]
      }
    ]
  };
}

/**
 * Generates and downloads `tolv-android-shortcut.json` for HTTP Shortcuts import.
 * Returns `true` on download trigger, or `false` when inputs or DOM APIs are unavailable.
 */
export function downloadHttpShortcutsConfig({ endpointUrl, token } = {}) {
  const cleanEndpoint = stripEndpointQuery(endpointUrl);
  const cleanToken = String(token || '').trim();
  if (!cleanEndpoint || !cleanToken) return false;
  if (
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return false;
  }

  const config = buildHttpShortcutsConfig({ endpointUrl: cleanEndpoint, token: cleanToken });
  const json = JSON.stringify(config, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  try {
    link.href = objectUrl;
    link.download = 'tolv-android-shortcut.json';
    link.style.display = 'none';
    const mountTarget = document.body || document.documentElement;
    if (mountTarget) mountTarget.appendChild(link);
    link.click();
    return true;
  } catch {
    return false;
  } finally {
    if (link.parentNode) link.parentNode.removeChild(link);
    if (typeof URL.revokeObjectURL === 'function') {
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    }
  }
}
