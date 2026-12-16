import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  HTTP_SHORTCUTS_PLAY_URL,
  buildHttpShortcutsConfig,
  detectShortcutPlatform,
  downloadHttpShortcutsConfig,
  parseQuickLaunchParams,
  stripQuickLaunchParamsFromUrl
} from '../src/androidShortcut.js';

test('public/manifest.json defines all 3 PWA shortcuts without share_target', () => {
  const raw = readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8');
  const manifest = JSON.parse(raw);

  assert.equal(manifest.name, 'Tolv');
  assert.equal(manifest.start_url, '/?quickAdd=true');
  assert.equal('share_target' in manifest, false);
  assert.ok(Array.isArray(manifest.shortcuts));
  assert.equal(manifest.shortcuts.length, 3);

  const byUrl = new Map(manifest.shortcuts.map((entry) => [entry.url, entry]));
  assert.equal(byUrl.get('/?quickAdd=true&type=expense')?.name, 'Log Expense');
  assert.equal(byUrl.get('/?quickAdd=true&type=income')?.name, 'Log Income');
  assert.equal(byUrl.get('/?quickAdd=true&type=expense&split=1')?.name, 'Split Expense');

  for (const shortcut of manifest.shortcuts) {
    assert.ok(shortcut.short_name);
    assert.ok(shortcut.description);
    assert.deepEqual(shortcut.icons, [{ src: '/logo.png', sizes: '512x512', type: 'image/png' }]);
  }
});

test('parseQuickLaunchParams parses recognized PWA shortcut query parameters safely', () => {
  assert.equal(parseQuickLaunchParams(''), null);
  assert.equal(parseQuickLaunchParams('?code=oauth_123&error=access_denied'), null);

  assert.deepEqual(parseQuickLaunchParams('?quickAdd=true&type=income'), {
    entryType: 'income',
    splitEnabled: false,
    amountStr: null,
    note: null
  });

  assert.deepEqual(parseQuickLaunchParams('?quickAdd=true&type=expense&split=1'), {
    entryType: 'expense',
    splitEnabled: true,
    amountStr: null,
    note: null
  });

  assert.deepEqual(parseQuickLaunchParams('?type=expense&amount=250.50&note=Coffee'), {
    entryType: 'expense',
    splitEnabled: false,
    amountStr: '250.5',
    note: 'Coffee'
  });

  assert.deepEqual(parseQuickLaunchParams('?split=true'), {
    entryType: 'expense',
    splitEnabled: true,
    amountStr: null,
    note: null
  });

  const longNote = 'x'.repeat(120);
  assert.deepEqual(parseQuickLaunchParams(`?type=TRANSFER&amount=1,250.75&note=${longNote}`), {
    entryType: 'transfer',
    splitEnabled: false,
    amountStr: '1250.75',
    note: 'x'.repeat(80)
  });

  assert.deepEqual(parseQuickLaunchParams('?quickAdd=true&amount=-50'), {
    entryType: null,
    splitEnabled: false,
    amountStr: null,
    note: null
  });
  assert.deepEqual(parseQuickLaunchParams('?quickAdd=true&amount=100000000'), {
    entryType: null,
    splitEnabled: false,
    amountStr: null,
    note: null
  });
});

test('stripQuickLaunchParamsFromUrl removes quick-launch params while preserving OAuth params and hash', () => {
  const prevWindow = globalThis.window;
  const replaceCalls = [];
  globalThis.window = {
    location: {
      href: 'https://tolv.app/?quickAdd=true&type=expense&split=1&amount=45&note=Tea&code=oauth_code_1&error=none#access_token=jwt123'
    },
    history: {
      state: { page: 1 },
      replaceState(state, title, url) {
        replaceCalls.push({ state, title, url });
      }
    }
  };

  try {
    const stripped = stripQuickLaunchParamsFromUrl();
    assert.equal(stripped, true);
    assert.equal(replaceCalls.length, 1);
    assert.deepEqual(replaceCalls[0].state, { page: 1 });
    assert.equal(replaceCalls[0].url, '/?code=oauth_code_1&error=none#access_token=jwt123');
  } finally {
    globalThis.window = prevWindow;
  }
});

test('detectShortcutPlatform detects Android user agents and defaults to ios', () => {
  const originalNavDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36' }
    });
    assert.equal(detectShortcutPlatform(), 'android');

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }
    });
    assert.equal(detectShortcutPlatform(), 'ios');
  } finally {
    if (originalNavDescriptor) {
      Object.defineProperty(globalThis, 'navigator', originalNavDescriptor);
    }
  }
});

test('buildHttpShortcutsConfig strips query token, embeds header auth, and generates syntactically valid script', () => {
  const endpointWithQuery = 'https://tolv.app/api/shortcut?token=old_leak';
  const token = 'tolv_tok_abc123';
  const config = buildHttpShortcutsConfig({ endpointUrl: endpointWithQuery, token });

  assert.equal(HTTP_SHORTCUTS_PLAY_URL, 'https://play.google.com/store/apps/details?id=ch.rmy.android.http_shortcuts');
  assert.equal(config.compatibilityVersion, 71);
  assert.equal(config.version, 71);
  assert.equal(config.categories.length, 1);
  assert.equal(config.categories[0].name, 'Tolv');
  assert.equal(config.categories[0].shortcuts.length, 1);

  const shortcut = config.categories[0].shortcuts[0];
  assert.equal(shortcut.name, 'Tolv Quick Log');
  assert.equal(shortcut.executionType, 'scripting');
  assert.equal(shortcut.iconName, 'flat_color_wallet');
  assert.ok(shortcut.codeOnPrepare.includes('"https://tolv.app/api/shortcut"'));
  assert.equal(shortcut.codeOnPrepare.includes('?token='), false);
  assert.ok(shortcut.codeOnPrepare.includes(JSON.stringify(token)));
  assert.ok(shortcut.codeOnPrepare.includes('X-Shortcut-Token'));

  // Validate generated script parses cleanly in JS engine
  const compiled = new Function(shortcut.codeOnPrepare);
  assert.equal(typeof compiled, 'function');

  // Execute generated script against mocked HTTP Shortcuts APIs to verify end-to-end GET -> POST payload
  const requests = [];
  const toasts = [];
  const vibrations = [];
  const runtime = new Function(
    'sendHttpRequest',
    'showSelection',
    'promptNumber',
    'prompt',
    'vibrate',
    'showToast',
    'showDialog',
    'abort',
    shortcut.codeOnPrepare
  );

  runtime(
    (url, opts) => {
      requests.push({ url, opts });
      if (opts.method === 'GET') {
        return {
          status: 'success',
          response: {
            body: JSON.stringify({
              types: ['Expense', 'Income'],
              wallets: ['UPI', 'Cash'],
              Expense: ['Food & Drinks', 'Transport'],
              categories: ['Food & Drinks', 'Transport']
            })
          }
        };
      }
      return {
        status: 'success',
        response: { body: '✅ -₹150 • Food & Drinks' }
      };
    },
    (options, title) => (title === 'Transaction Type' ? options[0] : title === 'Select Wallet' ? options[1] : options[0]),
    () => 150,
    () => 'Lunch',
    (pattern) => vibrations.push(pattern),
    (msg) => toasts.push(msg),
    (msg, title) => {
      throw new Error(`Unexpected dialog ${title}: ${msg}`);
    },
    () => {
      throw new Error('Unexpected abort');
    }
  );

  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'https://tolv.app/api/shortcut');
  assert.equal(requests[0].opts.headers['X-Shortcut-Token'], token);
  assert.equal(requests[1].url, 'https://tolv.app/api/shortcut');
  assert.equal(requests[1].opts.headers['X-Shortcut-Token'], token);
  assert.deepEqual(JSON.parse(requests[1].opts.body), {
    amount: 150,
    type: 'expense',
    wallet: 'Cash',
    category: 'Food & Drinks',
    note: 'Lunch'
  });
  assert.deepEqual(vibrations, ['click']);
  assert.deepEqual(toasts, ['✅ -₹150 • Food & Drinks']);

  // Missing inputs / non-browser env returns false cleanly
  assert.equal(downloadHttpShortcutsConfig({ endpointUrl: '', token }), false);
  assert.equal(downloadHttpShortcutsConfig({ endpointUrl: 'https://tolv.app/api/shortcut', token: '' }), false);
  assert.equal(downloadHttpShortcutsConfig({ endpointUrl: 'https://tolv.app/api/shortcut', token }), false);
});

test('SettingsTab shows only HTTP Shortcuts for Android in a single inline flow', () => {
  const settingsSrc = readFileSync(new URL('../src/components/SettingsTab.jsx', import.meta.url), 'utf8');

  assert.equal(settingsSrc.includes('PWA Shortcuts'), false, 'PWA Shortcuts option should be removed');
  assert.equal(settingsSrc.includes('Option 2'), false, 'Option 2 heading should be removed');
  assert.ok(settingsSrc.includes('HTTP Shortcuts (Headless)'));
  assert.ok(settingsSrc.includes('Allow triggering via Quick Settings Tile'));
  assert.ok(settingsSrc.includes('Allow triggering via secondary launcher app'));

  const step1Idx = settingsSrc.indexOf("renderAndroidStepHeader(1, 'Install HTTP Shortcuts')");
  const getAppIdx = settingsSrc.indexOf('Get HTTP Shortcuts');
  const step2Idx = settingsSrc.indexOf("renderAndroidStepHeader(2, 'Download Your Shortcut File')");
  const downloadBtnIdx = settingsSrc.indexOf('Download Android Shortcut (.json)');
  const step3Idx = settingsSrc.indexOf("renderAndroidStepHeader(3, 'Import & Verify')");
  const step4Idx = settingsSrc.indexOf("renderAndroidStepHeader(4, 'Run While Locked or Without Opening Any App')");

  assert.ok(step1Idx > -1 && getAppIdx > step1Idx, 'Get HTTP Shortcuts should appear inline under Step 1');
  assert.ok(step2Idx > getAppIdx && downloadBtnIdx > step2Idx, 'Download button should appear inline under Step 2');
  assert.ok(step3Idx > downloadBtnIdx && step4Idx > step3Idx, 'Steps 1-4 should follow a single top-to-bottom flow');
});
