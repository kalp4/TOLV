export const CURRENCY_PREFS_KEY = 'tapx_currency_prefs_v1';
export const FX_RATES_CACHE_KEY = 'tapx_fx_rates_v1';

// Official circulating ISO-4217 currencies of UN Member States and UN Observer States.
export const UN_CURRENCY_CODES = new Set([
  'AED', 'AFN', 'ALL', 'AMD', 'AOA', 'ARS', 'AUD', 'AZN',
  'BAM', 'BBD', 'BDT', 'BGN', 'BHD', 'BIF', 'BND', 'BOB',
  'BRL', 'BSD', 'BTN', 'BWP', 'BYN', 'BZD', 'CAD', 'CDF',
  'CHF', 'CLP', 'CNY', 'COP', 'CRC', 'CUP', 'CVE', 'CZK',
  'DJF', 'DKK', 'DOP', 'DZD', 'EGP', 'ERN', 'ETB', 'EUR',
  'FJD', 'GBP', 'GEL', 'GHS', 'GMD', 'GNF', 'GTQ', 'GYD',
  'HNL', 'HTG', 'HUF', 'IDR', 'ILS', 'INR', 'IQD', 'IRR',
  'ISK', 'JMD', 'JOD', 'JPY', 'KES', 'KGS', 'KHR', 'KMF',
  'KPW', 'KRW', 'KWD', 'KZT', 'LAK', 'LBP', 'LKR', 'LRD',
  'LSL', 'LYD', 'MAD', 'MDL', 'MGA', 'MKD', 'MMK', 'MNT',
  'MRU', 'MUR', 'MVR', 'MWK', 'MXN', 'MYR', 'MZN', 'NAD',
  'NGN', 'NIO', 'NOK', 'NPR', 'NZD', 'OMR', 'PAB', 'PEN',
  'PGK', 'PHP', 'PKR', 'PLN', 'PYG', 'QAR', 'RON', 'RSD',
  'RUB', 'RWF', 'SAR', 'SBD', 'SCR', 'SDG', 'SEK', 'SGD',
  'SLE', 'SOS', 'SRD', 'SSP', 'STN', 'SYP', 'SZL', 'THB',
  'TJS', 'TMT', 'TND', 'TOP', 'TRY', 'TTD', 'TZS', 'UAH',
  'UGX', 'USD', 'UYU', 'UZS', 'VES', 'VND', 'VUV', 'WST',
  'XAF', 'XCD', 'XOF', 'YER', 'ZAR', 'ZMW', 'ZWG'
]);

const CURATED_CURRENCY_OVERRIDES = [
  { code: 'INR', symbol: '₹', flag: '🇮🇳', name: 'Indian Rupee', locale: 'en-IN', decimals: 2 },
  { code: 'USD', symbol: '$', flag: '🇺🇸', name: 'US Dollar', locale: 'en-US', decimals: 2 },
  { code: 'EUR', symbol: '€', flag: '🇪🇺', name: 'Euro', locale: 'en-IE', decimals: 2 },
  { code: 'GHS', symbol: 'GH₵', flag: '🇬🇭', name: 'Ghanaian Cedi', locale: 'en-GH', decimals: 2 },
  { code: 'AED', symbol: 'د.إ', flag: '🇦🇪', name: 'UAE Dirham', locale: 'en-US', decimals: 2 },
  { code: 'GBP', symbol: '£', flag: '🇬🇧', name: 'British Pound', locale: 'en-GB', decimals: 2 },
  { code: 'SGD', symbol: 'S$', flag: '🇸🇬', name: 'Singapore Dollar', locale: 'en-SG', decimals: 2 },
  { code: 'JPY', symbol: '¥', flag: '🇯🇵', name: 'Japanese Yen', locale: 'ja-JP', decimals: 0 },
  { code: 'CAD', symbol: 'C$', flag: '🇨🇦', name: 'Canadian Dollar', locale: 'en-CA', decimals: 2 },
  { code: 'AUD', symbol: 'A$', flag: '🇦🇺', name: 'Australian Dollar', locale: 'en-AU', decimals: 2 },
  { code: 'CHF', symbol: 'CHF', flag: '🇨🇭', name: 'Swiss Franc', locale: 'de-CH', decimals: 2 },
  { code: 'THB', symbol: '฿', flag: '🇹🇭', name: 'Thai Baht', locale: 'en-US', decimals: 2 },
  { code: 'KRW', symbol: '₩', flag: '🇰🇷', name: 'South Korean Won', locale: 'ko-KR', decimals: 0 },
  { code: 'CNY', symbol: '¥', flag: '🇨🇳', name: 'Chinese Yuan', locale: 'zh-CN', decimals: 2 },
  { code: 'MYR', symbol: 'RM', flag: '🇲🇾', name: 'Malaysian Ringgit', locale: 'en-MY', decimals: 2 },
  { code: 'SAR', symbol: 'SAR', flag: '🇸🇦', name: 'Saudi Riyal', locale: 'en-US', decimals: 2 },
  { code: 'QAR', symbol: 'QAR', flag: '🇶🇦', name: 'Qatari Riyal', locale: 'en-US', decimals: 2 },
  { code: 'KWD', symbol: 'KWD', flag: '🇰🇼', name: 'Kuwaiti Dinar', locale: 'en-US', decimals: 3 },
  { code: 'BHD', symbol: 'BHD', flag: '🇧🇭', name: 'Bahraini Dinar', locale: 'en-US', decimals: 3 },
  { code: 'OMR', symbol: 'OMR', flag: '🇴🇲', name: 'Omani Rial', locale: 'en-US', decimals: 3 },
  { code: 'NZD', symbol: 'NZ$', flag: '🇳🇿', name: 'New Zealand Dollar', locale: 'en-NZ', decimals: 2 },
  { code: 'IDR', symbol: 'Rp', flag: '🇮🇩', name: 'Indonesian Rupiah', locale: 'id-ID', decimals: 0 },
  { code: 'VND', symbol: '₫', flag: '🇻🇳', name: 'Vietnamese Dong', locale: 'vi-VN', decimals: 0 },
  { code: 'PHP', symbol: '₱', flag: '🇵🇭', name: 'Philippine Peso', locale: 'en-PH', decimals: 2 },
  { code: 'BRL', symbol: 'R$', flag: '🇧🇷', name: 'Brazilian Real', locale: 'pt-BR', decimals: 2 },
  { code: 'MXN', symbol: 'MX$', flag: '🇲🇽', name: 'Mexican Peso', locale: 'es-MX', decimals: 2 },
  { code: 'ZAR', symbol: 'R', flag: '🇿🇦', name: 'South African Rand', locale: 'en-ZA', decimals: 2 },
  { code: 'TRY', symbol: '₺', flag: '🇹🇷', name: 'Turkish Lira', locale: 'tr-TR', decimals: 2 },
  { code: 'PLN', symbol: 'zł', flag: '🇵🇱', name: 'Polish Zloty', locale: 'pl-PL', decimals: 2 },
  { code: 'SEK', symbol: 'kr', flag: '🇸🇪', name: 'Swedish Krona', locale: 'sv-SE', decimals: 2 },
  { code: 'NOK', symbol: 'kr', flag: '🇳🇴', name: 'Norwegian Krone', locale: 'nb-NO', decimals: 2 },
  { code: 'DKK', symbol: 'kr', flag: '🇩🇰', name: 'Danish Krone', locale: 'da-DK', decimals: 2 },
  { code: 'ILS', symbol: '₪', flag: '🇮🇱', name: 'Israeli New Shekel', locale: 'he-IL', decimals: 2 },
  { code: 'PKR', symbol: '₨', flag: '🇵🇰', name: 'Pakistani Rupee', locale: 'en-PK', decimals: 2 },
  { code: 'BDT', symbol: '৳', flag: '🇧🇩', name: 'Bangladeshi Taka', locale: 'en-BD', decimals: 2 },
  { code: 'LKR', symbol: 'Rs', flag: '🇱🇰', name: 'Sri Lankan Rupee', locale: 'en-LK', decimals: 2 },
  { code: 'NPR', symbol: 'Rs', flag: '🇳🇵', name: 'Nepalese Rupee', locale: 'en-NP', decimals: 2 },
  { code: 'EGP', symbol: 'E£', flag: '🇪🇬', name: 'Egyptian Pound', locale: 'en-EG', decimals: 2 },
  { code: 'NGN', symbol: '₦', flag: '🇳🇬', name: 'Nigerian Naira', locale: 'en-NG', decimals: 2 },
  { code: 'KES', symbol: 'KSh', flag: '🇰🇪', name: 'Kenyan Shilling', locale: 'en-KE', decimals: 2 },
  { code: 'RUB', symbol: '₽', flag: '🇷🇺', name: 'Russian Ruble', locale: 'ru-RU', decimals: 2 },
  { code: 'UAH', symbol: '₴', flag: '🇺🇦', name: 'Ukrainian Hryvnia', locale: 'uk-UA', decimals: 2 }
];

// Fast quick-pick currencies rendered before expanding the full searchable UN currency list.
export const CURRENCIES = CURATED_CURRENCY_OVERRIDES.slice(0, 5);

// Offline reference fallback rates anchored at USD = 1.0 until live FX rates finish syncing.
export const DEFAULT_RATES_USD = {
  USD: 1,
  INR: 92.59,
  EUR: 0.919,
  GHS: 15.5,
  GBP: 0.767,
  AED: 3.6725,
  SGD: 1.292,
  JPY: 160.36,
  CAD: 1.426,
  AUD: 1.509,
  CHF: 0.845,
  THB: 33.9,
  KRW: 1327.18,
  CNY: 6.68,
  MYR: 4.13,
  SAR: 3.75,
  QAR: 3.64,
  KWD: 0.309,
  BHD: 0.376,
  OMR: 0.384,
  NZD: 1.844,
  IDR: 18359,
  VND: 25971,
  PHP: 63.87,
  BRL: 5.57,
  MXN: 19.65,
  ZAR: 17.4,
  TRY: 50.84,
  PLN: 4.08,
  SEK: 10.3,
  NOK: 9.81,
  DKK: 6.85,
  ILS: 3.25,
  PKR: 276.75,
  BDT: 125.67,
  LKR: 332.75,
  NPR: 148.16,
  EGP: 54.08,
  NGN: 1366.7,
  KES: 130.17,
  RUB: 82.78,
  UAH: 45.16,
  KPW: 900
};

const CURATED_BY_CODE = new Map(CURATED_CURRENCY_OVERRIDES.map((c) => [c.code, c]));
const EXTRA_FRIENDLY_NAMES = {
  SLE: 'Sierra Leonean Leone',
  ZWG: 'Zimbabwe Gold'
};
const SPECIAL_FLAG_MAP = {
  EUR: '🇪🇺',
  XAF: '🌍',
  XCD: '🌴',
  XOF: '🌍'
};

const SYMBOL_TO_CODE = {
  '₹': 'INR',
  rs: 'INR',
  'rs.': 'INR',
  inr: 'INR',
  $: 'USD',
  us$: 'USD',
  usd: 'USD',
  '€': 'EUR',
  eur: 'EUR',
  'gh₵': 'GHS',
  '₵': 'GHS',
  ghs: 'GHS',
  '£': 'GBP',
  gbp: 'GBP',
  'د.إ': 'AED',
  aed: 'AED',
  s$: 'SGD',
  sgd: 'SGD',
  '¥': 'JPY',
  jpy: 'JPY',
  c$: 'CAD',
  cad: 'CAD',
  a$: 'AUD',
  aud: 'AUD',
  chf: 'CHF',
  '฿': 'THB',
  thb: 'THB',
  '₩': 'KRW',
  krw: 'KRW',
  '₫': 'VND',
  vnd: 'VND',
  '₱': 'PHP',
  php: 'PHP',
  '₺': 'TRY',
  '₪': 'ILS',
  '₦': 'NGN',
  '৳': 'BDT',
  '₴': 'UAH',
  '₽': 'RUB',
  zł: 'PLN'
};

const FX_FALLBACK_MAX_AGE_MS = 60 * 60 * 1000;
const FX_ATTEMPT_COOLDOWN_MS = 60 * 1000;
const MIN_FULL_UN_FX_COUNT = 135;

const META_CACHE = new Map();
let cachedAllCurrencies = null;
let inflightFxFetch = null;
let lastFxAttemptMs = 0;

let currencyDisplayNames = null;
let regionDisplayNames = null;
try {
  if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
    currencyDisplayNames = new Intl.DisplayNames(['en'], { type: 'currency' });
    regionDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });
  }
} catch {
  currencyDisplayNames = null;
  regionDisplayNames = null;
}

function isoCountryToFlagEmoji(countryCode) {
  if (!/^[A-Z]{2}$/.test(countryCode)) return '';
  const A = 0x1f1e6 - 65;
  return String.fromCodePoint(A + countryCode.charCodeAt(0), A + countryCode.charCodeAt(1));
}

function resolveCurrencyFlag(code) {
  if (SPECIAL_FLAG_MAP[code]) return SPECIAL_FLAG_MAP[code];
  const prefix = code.slice(0, 2);
  if (regionDisplayNames) {
    try {
      const regionName = regionDisplayNames.of(prefix);
      if (regionName && regionName !== prefix) {
        return isoCountryToFlagEmoji(prefix) || '💱';
      }
    } catch {
      // Ignore invalid 2-letter region prefix
    }
  }
  return '💱';
}

function resolveIntlCurrencyMeta(code) {
  if (CURATED_BY_CODE.has(code)) return CURATED_BY_CODE.get(code);
  if (META_CACHE.has(code)) return META_CACHE.get(code);

  let name = EXTRA_FRIENDLY_NAMES[code] || code;
  if (!EXTRA_FRIENDLY_NAMES[code] && currencyDisplayNames) {
    try {
      const rawName = currencyDisplayNames.of(code) || code;
      // Strip historical year suffixes like "(1973–2017)" or "(1964—2022)" returned by ICU/Safari.
      name = rawName.replace(/\s*\([^)]*\d{3,4}[^)]*\)/g, '').replace(/\s+/g, ' ').trim() || code;
    } catch {
      name = code;
    }
  }

  let symbol = code;
  let decimals = 2;
  try {
    const nf = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      currencyDisplay: 'narrowSymbol'
    });
    decimals = nf.resolvedOptions().maximumFractionDigits ?? 2;
    const part = nf.formatToParts(0).find((p) => p.type === 'currency')?.value;
    if (part) symbol = part;
  } catch {
    symbol = code;
    decimals = 2;
  }

  const meta = {
    code,
    symbol,
    flag: resolveCurrencyFlag(code),
    name,
    locale: 'en-US',
    decimals
  };
  META_CACHE.set(code, meta);
  return meta;
}

export function isSupportedCurrencyCode(raw) {
  const upper = String(raw || '').trim().toUpperCase();
  return UN_CURRENCY_CODES.has(upper);
}

export function roundForCurrency(value, currencyCode = 'INR') {
  const num = Number(value) || 0;
  const decimals = getCurrencyMeta(currencyCode).decimals;
  const factor = 10 ** decimals;
  const sign = num < 0 ? -1 : 1;
  const rounded = (sign * Math.round((Math.abs(num) + Number.EPSILON) * factor)) / factor;
  return rounded === 0 ? 0 : rounded;
}

export function normalizeCurrencyCode(raw, fallback = 'INR') {
  const fallbackUpper = String(fallback || '').trim().toUpperCase();
  const safeFallback = UN_CURRENCY_CODES.has(fallbackUpper) ? fallbackUpper : 'INR';
  const text = String(raw || '').trim();
  if (!text) return safeFallback;
  const upper = text.toUpperCase();
  if (UN_CURRENCY_CODES.has(upper)) return upper;
  const lower = text.toLowerCase();
  if (SYMBOL_TO_CODE[lower] && UN_CURRENCY_CODES.has(SYMBOL_TO_CODE[lower])) {
    return SYMBOL_TO_CODE[lower];
  }
  return safeFallback;
}

export function getCurrencyMeta(rawCode = 'INR') {
  const code = normalizeCurrencyCode(rawCode, 'INR');
  return resolveIntlCurrencyMeta(code);
}

export function getCurrencySymbol(rawCode = 'INR') {
  return getCurrencyMeta(rawCode).symbol;
}

export function getAllCurrencies() {
  if (cachedAllCurrencies) return cachedAllCurrencies;

  const seen = new Set();
  const popularList = [];
  for (const item of CURATED_CURRENCY_OVERRIDES) {
    if (!UN_CURRENCY_CODES.has(item.code) || seen.has(item.code)) continue;
    seen.add(item.code);
    popularList.push(item);
  }

  const remaining = Array.from(UN_CURRENCY_CODES)
    .filter((code) => !seen.has(code))
    .sort()
    .map((code) => resolveIntlCurrencyMeta(code));

  cachedAllCurrencies = [...popularList, ...remaining];
  return cachedAllCurrencies;
}

export function searchCurrencies(query = '') {
  const all = getAllCurrencies();
  const trimmed = String(query || '').trim();
  if (!trimmed) return all;

  const qLower = trimmed.toLowerCase();
  const qUpper = trimmed.toUpperCase();

  const exactCode = [];
  const prefixCode = [];
  const nameOrSymbol = [];

  for (const item of all) {
    const codeUpper = item.code.toUpperCase();
    const nameLower = item.name.toLowerCase();
    const symLower = item.symbol.toLowerCase();

    if (codeUpper === qUpper) {
      exactCode.push(item);
    } else if (codeUpper.startsWith(qUpper)) {
      prefixCode.push(item);
    } else if (
      nameLower.includes(qLower) ||
      symLower.includes(qLower) ||
      codeUpper.includes(qUpper)
    ) {
      nameOrSymbol.push(item);
    }
  }

  return [...exactCode, ...prefixCode, ...nameOrSymbol];
}

export function resolveWalletCurrency(wallet, walletCurrenciesMap = null, homeCurrency = 'INR') {
  const raw = wallet?.currency || walletCurrenciesMap?.[wallet?.id] || homeCurrency;
  return normalizeCurrencyCode(raw, normalizeCurrencyCode(homeCurrency, 'INR'));
}

export function enrichAccountsWithCurrency(accounts, walletCurrenciesMap = null, homeCurrency = 'INR') {
  const baseHome = normalizeCurrencyCode(homeCurrency, 'INR');
  return (Array.isArray(accounts) ? accounts : []).map((wallet) => ({
    ...wallet,
    currency: resolveWalletCurrency(wallet, walletCurrenciesMap, baseHome)
  }));
}

function mergeSafeRates(ratesObj) {
  const merged = { ...DEFAULT_RATES_USD };
  if (ratesObj && typeof ratesObj === 'object') {
    for (const [k, v] of Object.entries(ratesObj)) {
      const code = String(k).trim().toUpperCase();
      const val = Number(v);
      if (UN_CURRENCY_CODES.has(code) && Number.isFinite(val) && val > 0) {
        merged[code] = val;
      }
    }
  }
  return merged;
}

export function formatCurrencyAmount(
  amount,
  currencyCode = 'INR',
  { minimumFractionDigits, maximumFractionDigits, showCode = false, signed = true } = {}
) {
  const meta = getCurrencyMeta(currencyCode);
  const numeric = Number(amount) || 0;
  const abs = Math.abs(numeric);
  const maxFrac =
    typeof maximumFractionDigits === 'number'
      ? Math.min(meta.decimals, maximumFractionDigits)
      : meta.decimals;
  const minFrac =
    typeof minimumFractionDigits === 'number' ? Math.min(maxFrac, minimumFractionDigits) : 0;
  const factor = 10 ** maxFrac;
  const roundedAbs = Math.round((abs + Number.EPSILON) * factor) / factor;
  const signPrefix = signed && numeric < 0 && roundedAbs > 0 ? '-' : '';
  const needsSpace = /[A-Za-z0-9\u0600-\u06FF]$/.test(meta.symbol);
  const prefix = needsSpace ? `${meta.symbol} ` : meta.symbol;
  const formatted = roundedAbs.toLocaleString(meta.locale, {
    minimumFractionDigits: minFrac,
    maximumFractionDigits: maxFrac
  });
  const appendCode = showCode && meta.symbol.toUpperCase() !== meta.code;
  return appendCode
    ? `${signPrefix}${prefix}${formatted} ${meta.code}`
    : `${signPrefix}${prefix}${formatted}`;
}

export function convertCurrencyAmount(amount, fromCode, toCode, ratesObj = DEFAULT_RATES_USD) {
  const numeric = Number(amount) || 0;
  const from = normalizeCurrencyCode(fromCode, 'INR');
  const to = normalizeCurrencyCode(toCode, 'INR');
  if (!numeric || from === to) return roundForCurrency(numeric, to);

  const rates = mergeSafeRates(ratesObj);
  const fromRate = Number(rates[from]);
  const toRate = Number(rates[to]);
  if (!Number.isFinite(fromRate) || fromRate <= 0 || !Number.isFinite(toRate) || toRate <= 0) {
    return roundForCurrency(numeric, to);
  }
  return roundForCurrency((numeric / fromRate) * toRate, to);
}

export function getExchangeRate(fromCode, toCode, ratesObj = DEFAULT_RATES_USD) {
  const from = normalizeCurrencyCode(fromCode, 'INR');
  const to = normalizeCurrencyCode(toCode, 'INR');
  if (from === to) return 1;
  const rates = mergeSafeRates(ratesObj);
  const fromRate = Number(rates[from]);
  const toRate = Number(rates[to]);
  if (!Number.isFinite(fromRate) || fromRate <= 0 || !Number.isFinite(toRate) || toRate <= 0) {
    return 1;
  }
  return toRate / fromRate;
}

export function filterUnRates(rawRates) {
  const filtered = { USD: 1 };
  if (!rawRates || typeof rawRates !== 'object') return filtered;
  for (const [k, v] of Object.entries(rawRates)) {
    const code = String(k).trim().toUpperCase();
    const val = Number(v);
    if (UN_CURRENCY_CODES.has(code) && Number.isFinite(val) && val > 0) {
      filtered[code] = val;
    }
  }
  return filtered;
}

export function loadCachedFxRates() {
  try {
    const raw = localStorage.getItem(FX_RATES_CACHE_KEY);
    if (!raw) {
      return { rates: { ...DEFAULT_RATES_USD }, updatedAt: '', nextUpdateAt: '', isFresh: false };
    }
    const parsed = JSON.parse(raw);
    const cleanedSaved = filterUnRates(parsed?.rates);
    const savedCount = Object.keys(cleanedSaved).length;
    const mergedRates = { ...DEFAULT_RATES_USD, ...cleanedSaved };
    const updatedAt = typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : '';
    const nextUpdateAt = typeof parsed?.nextUpdateAt === 'string' ? parsed.nextUpdateAt : '';
    const fetchedAt = typeof parsed?.fetchedAt === 'string' ? parsed.fetchedAt : updatedAt;

    const now = Date.now();
    const nextMs = Date.parse(nextUpdateAt) || 0;
    const fetchedMs = Date.parse(fetchedAt) || 0;

    // Fresh if full UN coverage is cached AND either upstream hasn't scheduled its next publication yet,
    // or fallback age is within 1 hour when no nextUpdateAt was provided.
    const hasFullCoverage = savedCount >= MIN_FULL_UN_FX_COUNT;
    const isFresh =
      hasFullCoverage &&
      (nextMs > 0
        ? now < nextMs
        : fetchedMs > 0 && now - fetchedMs < FX_FALLBACK_MAX_AGE_MS);

    return { rates: mergedRates, updatedAt, nextUpdateAt, isFresh };
  } catch {
    return { rates: { ...DEFAULT_RATES_USD }, updatedAt: '', nextUpdateAt: '', isFresh: false };
  }
}

export function saveCachedFxRates(
  ratesObj,
  updatedAt = new Date().toISOString(),
  { nextUpdateAt = '', fetchedAt = new Date().toISOString() } = {}
) {
  const cleaned = filterUnRates(ratesObj);
  const merged = { ...DEFAULT_RATES_USD, ...cleaned };
  try {
    localStorage.setItem(
      FX_RATES_CACHE_KEY,
      JSON.stringify({ rates: merged, updatedAt, nextUpdateAt, fetchedAt })
    );
  } catch {}
  return {
    rates: merged,
    updatedAt,
    nextUpdateAt,
    isFresh: Object.keys(cleaned).length >= MIN_FULL_UN_FX_COUNT
  };
}

function extractRatesPayload(data) {
  if (!data || typeof data !== 'object') return null;

  // Format 1: /api/rates or open.er-api.com ({ rates: { USD: ... }, updatedAt / time_last_update_unix })
  if (data.rates && typeof data.rates === 'object' && Number(data.rates.INR || data.rates.EUR) > 0) {
    const updatedAt =
      typeof data.updatedAt === 'string'
        ? data.updatedAt
        : Number(data.time_last_update_unix) > 0
        ? new Date(Number(data.time_last_update_unix) * 1000).toISOString()
        : new Date().toISOString();
    const nextUpdateAt =
      typeof data.nextUpdateAt === 'string'
        ? data.nextUpdateAt
        : Number(data.time_next_update_unix) > 0
        ? new Date(Number(data.time_next_update_unix) * 1000).toISOString()
        : '';
    return { rates: data.rates, updatedAt, nextUpdateAt };
  }

  // Format 2: @fawazahmed0/currency-api CDN ({ date: 'YYYY-MM-DD', usd: { inr: ..., eur: ... } })
  if (data.usd && typeof data.usd === 'object' && Number(data.usd.inr || data.usd.eur) > 0) {
    const updatedAt =
      typeof data.date === 'string' && !Number.isNaN(Date.parse(data.date))
        ? new Date(`${data.date}T00:00:00Z`).toISOString()
        : new Date().toISOString();
    return { rates: data.usd, updatedAt, nextUpdateAt: '' };
  }

  return null;
}

export async function fetchLatestFxRates({ force = false } = {}) {
  const current = loadCachedFxRates();
  if (!force && current.isFresh) return current;
  if (inflightFxFetch) return inflightFxFetch;

  const now = Date.now();
  if (!force && lastFxAttemptMs > 0 && now - lastFxAttemptMs < FX_ATTEMPT_COOLDOWN_MS) {
    return current;
  }
  lastFxAttemptMs = now;

  inflightFxFetch = (async () => {
    const endpoints = [
      '/api/rates',
      'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json',
      'https://open.er-api.com/v6/latest/USD'
    ];
    for (const url of endpoints) {
      try {
        const res = await fetch(url, { headers: { Accept: 'application/json' } });
        if (!res.ok) continue;
        const json = await res.json();
        const extracted = extractRatesPayload(json);
        if (extracted) {
          return saveCachedFxRates(extracted.rates, extracted.updatedAt, {
            nextUpdateAt: extracted.nextUpdateAt
          });
        }
      } catch {
        // Fall through to CDN / direct upstream / cached rates
      }
    }
    return current;
  })();

  try {
    return await inflightFxFetch;
  } finally {
    inflightFxFetch = null;
  }
}

export function loadCurrencyPrefs(fallbackHomeCurrency = 'INR') {
  const safeDefault = normalizeCurrencyCode(fallbackHomeCurrency, 'INR');
  try {
    const raw = localStorage.getItem(CURRENCY_PREFS_KEY);
    if (!raw) return { homeCurrency: safeDefault, walletCurrencies: {}, updatedAt: '' };
    const parsed = JSON.parse(raw);
    const walletCurrencies = {};
    if (parsed?.walletCurrencies && typeof parsed.walletCurrencies === 'object') {
      for (const [id, code] of Object.entries(parsed.walletCurrencies)) {
        if (id && code) walletCurrencies[id] = normalizeCurrencyCode(code, safeDefault);
      }
    }
    return {
      homeCurrency: normalizeCurrencyCode(parsed?.homeCurrency, safeDefault),
      walletCurrencies,
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : '',
      ownerUserId: typeof parsed?.ownerUserId === 'string' ? parsed.ownerUserId : ''
    };
  } catch {
    return { homeCurrency: safeDefault, walletCurrencies: {}, updatedAt: '', ownerUserId: '' };
  }
}

export function saveCurrencyPrefs({ homeCurrency, walletCurrencies = {}, updatedAt = '', ownerUserId = '' }) {
  const cleanedHome = normalizeCurrencyCode(homeCurrency, 'INR');
  const cleanedWallets = {};
  if (walletCurrencies && typeof walletCurrencies === 'object') {
    for (const [id, code] of Object.entries(walletCurrencies)) {
      if (id && code) cleanedWallets[id] = normalizeCurrencyCode(code, cleanedHome);
    }
  }
  const cleanOwner = typeof ownerUserId === 'string' ? ownerUserId : '';
  const next = {
    homeCurrency: cleanedHome,
    walletCurrencies: cleanedWallets,
    updatedAt: String(updatedAt || ''),
    ...(cleanOwner ? { ownerUserId: cleanOwner } : {})
  };
  try {
    localStorage.setItem(CURRENCY_PREFS_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function buildCloudCurrencyPayload({
  homeCurrency = 'INR',
  walletCurrencies = {},
  updatedAt = new Date().toISOString()
} = {}) {
  const home = normalizeCurrencyCode(homeCurrency, 'INR');
  const wallets = {};
  if (walletCurrencies && typeof walletCurrencies === 'object') {
    for (const [id, code] of Object.entries(walletCurrencies)) {
      if (id && code) wallets[id] = normalizeCurrencyCode(code, home);
    }
  }
  return {
    v: 1,
    homeCurrency: home,
    walletCurrencies: wallets,
    updatedAt
  };
}

export function mergeCloudCurrencyPayload(localState, remotePayload) {
  const local = localState || {};
  const localWallets = local.walletCurrencies && typeof local.walletCurrencies === 'object'
    ? local.walletCurrencies
    : {};
  const localHome = normalizeCurrencyCode(local.homeCurrency, 'INR');

  if (!remotePayload || typeof remotePayload !== 'object') {
    return {
      homeCurrency: localHome,
      walletCurrencies: { ...localWallets },
      updatedAt: local.updatedAt || '',
      changed: false,
      needsPush: false
    };
  }

  const remoteTs = Date.parse(remotePayload.updatedAt || '') || 0;
  const localTs = Date.parse(local.updatedAt || '') || 0;
  const preferRemote = remoteTs > localTs;

  const remoteHome = normalizeCurrencyCode(remotePayload.homeCurrency, localHome);
  const remoteWallets = remotePayload.walletCurrencies && typeof remotePayload.walletCurrencies === 'object'
    ? remotePayload.walletCurrencies
    : {};

  const mergedWallets = {};
  const allIds = new Set([...Object.keys(localWallets), ...Object.keys(remoteWallets)]);
  for (const id of allIds) {
    const pick = preferRemote
      ? remoteWallets[id] || localWallets[id]
      : localWallets[id] || remoteWallets[id];
    if (pick) mergedWallets[id] = normalizeCurrencyCode(pick, preferRemote ? remoteHome : localHome);
  }

  const finalHome = preferRemote ? remoteHome : localHome;
  const finalUpdatedAt = preferRemote
    ? String(remotePayload.updatedAt || '')
    : String(local.updatedAt || remotePayload.updatedAt || '');

  const walletsChanged =
    Object.keys(mergedWallets).length !== Object.keys(localWallets).length ||
    Object.keys(mergedWallets).some((k) => mergedWallets[k] !== localWallets[k]);

  const changed = walletsChanged || finalHome !== localHome;
  const remoteMissingLocalKeys = Object.keys(mergedWallets).some((k) => remoteWallets[k] !== mergedWallets[k]);

  return {
    homeCurrency: finalHome,
    walletCurrencies: mergedWallets,
    updatedAt: finalUpdatedAt,
    changed,
    needsPush: !preferRemote && (localTs > remoteTs || remoteMissingLocalKeys)
  };
}