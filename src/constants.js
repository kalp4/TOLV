export {
  CUSTOM_THEMES_KEY,
  SURFACE_STYLE_KEY,
  THEME_KEY,
  THEME_MODE_KEY,
  THEME_PAINT_CACHE_KEY,
  THEME_UPDATED_AT_KEY,
  getContrastInkColor,
  getThemeTokens
} from './themes.js';

export {
  CATALOG_ICON_KEYS,
  ICON_CATALOG,
  ICON_GROUPS,
  LEGACY_EMOJI_TO_ICON_ID,
  SYSTEM_ICON_KEYS,
  isKnownIconValue,
  normalizeLegacyEmoji,
  resolveIconKey
} from './iconCatalog.js';

export const SHARED_ICLOUD_SHORTCUT_URL =
  'https://www.icloud.com/shortcuts/d6b44f6847754d37a5b9599c086b5044';

export const ACCOUNT_TYPES = ['UPI / Wallet', 'Cash', 'Bank', 'Card', 'Savings'];

export const ACCOUNT_COLORS = [
  '#FF5470',
  '#22D38A',
  '#FFB800',
  '#38BDF8',
  '#A78BFA',
  '#FF7A2F',
  '#C8FF2E',
  '#F472B6',
  '#2DD4BF',
  '#818CF8',
  '#FB923C',
  '#34D399'
];

// Keep named alias for shared analytics module compatibility.
export const WALLET_COLORS = ACCOUNT_COLORS;

export const CHART_COLORS = [
  '#FF5470',
  '#22D38A',
  '#FFB800',
  '#38BDF8',
  '#A78BFA',
  '#FF7A2F',
  '#F472B6',
  '#2DD4BF'
];

export const DEFAULT_ACCOUNTS_TEMPLATE = [
  { name: 'UPI', type: 'UPI / Wallet', balance: 0, color: '#38BDF8', icon: 'zap' },
  { name: 'Cash', type: 'Cash', balance: 0, color: '#22D38A', icon: 'banknote' }
];

export const DEFAULT_CATEGORIES_TEMPLATE = [
  { name: 'Food', type: 'expense', icon: 'utensils', color: '#FF5470', monthly_budget: null },
  { name: 'Grocery', type: 'expense', icon: 'shopping-cart', color: '#22D38A', monthly_budget: null },
  { name: 'Transport', type: 'expense', icon: 'fuel', color: '#FFB800', monthly_budget: null },
  { name: 'Shopping', type: 'expense', icon: 'shopping-bag', color: '#A78BFA', monthly_budget: null },
  { name: 'Entertainment', type: 'expense', icon: 'clapperboard', color: '#F472B6', monthly_budget: null },
  { name: 'Bills', type: 'expense', icon: 'zap', color: '#38BDF8', monthly_budget: null },
  { name: 'Other', type: 'expense', icon: 'tag', color: '#FF7A2F', monthly_budget: null },
  { name: 'Money In', type: 'income', icon: 'wallet', color: '#22D38A', monthly_budget: null },
  { name: 'Other', type: 'income', icon: 'circle-dollar-sign', color: '#2DD4BF', monthly_budget: null }
];

export const NAV_TABS = [
  { id: 'pad', label: 'Keypad' },
  { id: 'wallets', label: 'Accounts' },
  { id: 'analytics', label: 'Insights' },
  { id: 'settings', label: 'Settings' }
];

export const CACHE_KEY = 'tapx_local_cache_v4';
export const SOUND_KEY = 'tapx_sound_pref';
export const PRIVACY_KEY = 'tapx_privacy_pref';
export const SEEDED_KEY_PREFIX = 'tapx_seeded_user_';
export const SAVED_ACCOUNTS_KEY = 'tapx_saved_accounts_v1';
export const OFFLINE_QUEUE_KEY = 'tapx_offline_queue_v1';
export const SYNC_OUTBOX_KEY = 'velo_sync_outbox_v2';
export const SYNC_CHANNEL_NAME = 'velo_workspace_sync_v1';
export const SYNC_WATERMARK_KEY_PREFIX = 'velo_sync_watermark_';
export const RPC_CAPABILITY_KEY = 'velo_rpc_capability_v1';
