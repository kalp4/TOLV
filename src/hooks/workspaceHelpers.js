import { SAVED_ACCOUNTS_KEY, SYNC_WATERMARK_KEY_PREFIX } from '../constants';
import { sortTransactionsDesc } from '../ledger';

let swSafetyPredicate = () => true;
let swReloadListener = null;

export function registerSwSafetyCheck(predicate) {
  swSafetyPredicate = typeof predicate === 'function' ? predicate : () => true;
  return () => {
    swSafetyPredicate = () => true;
  };
}

export function registerSwReloadListener(listener) {
  swReloadListener = typeof listener === 'function' ? listener : null;
  return () => {
    if (swReloadListener === listener) swReloadListener = null;
  };
}

export function isSafeToReloadForSw() {
  return swSafetyPredicate();
}

export function notifySwReloadReady() {
  if (typeof swReloadListener === 'function' && swSafetyPredicate()) {
    swReloadListener();
  }
}

export function formatLocalDate(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-');
}

export function getTodayDateString() {
  return formatLocalDate(new Date());
}

export function buildIsoTimestampForDate(dateStr, referenceIso = null) {
  if (!dateStr || (!referenceIso && dateStr === getTodayDateString())) {
    return new Date().toISOString();
  }
  const ref = referenceIso ? new Date(referenceIso) : new Date();
  const validRef = !isNaN(ref.getTime()) ? ref : new Date();
  const [year, month, day] = dateStr.split('-').map(Number);
  if (!year || !month || !day) return new Date().toISOString();
  return new Date(year, month - 1, day, validRef.getHours(), validRef.getMinutes(), validRef.getSeconds(), 0).toISOString();
}

export function mergeTransactionsHeadWithOlder(headTxs, existingTxs) {
  const head = Array.isArray(headTxs) ? headTxs : [];
  const existing = Array.isArray(existingTxs) ? existingTxs : [];
  if (existing.length === 0) return sortTransactionsDesc(head);

  const headIds = new Set(head.map((tx) => tx?.id).filter(Boolean));
  let oldestHeadTs = Infinity;
  for (const tx of head) {
    const ts = tx?.created_at ? Date.parse(tx.created_at) : NaN;
    if (Number.isFinite(ts) && ts < oldestHeadTs) oldestHeadTs = ts;
  }

  const keptOlder = [];
  for (const tx of existing) {
    if (!tx?.id || headIds.has(tx.id) || tx.pendingSync) continue;
    const ts = tx?.created_at ? Date.parse(tx.created_at) : NaN;
    if (head.length === 0 || !Number.isFinite(oldestHeadTs) || (Number.isFinite(ts) && ts < oldestHeadTs)) {
      keptOlder.push(tx);
    }
  }
  return sortTransactionsDesc([...head, ...keptOlder]);
}

export function readSyncWatermark(uid) {
  if (!uid) return '';
  try {
    return localStorage.getItem(`${SYNC_WATERMARK_KEY_PREFIX}${uid}`) || '';
  } catch {
    return '';
  }
}

export function writeSyncWatermark(uid, digestObj) {
  if (!uid || !digestObj) return;
  try {
    localStorage.setItem(`${SYNC_WATERMARK_KEY_PREFIX}${uid}`, JSON.stringify(digestObj));
  } catch {}
}

export function mergeSavedProfileList(profiles, user) {
  if (!user?.id || !user?.email) return profiles;
  const meta = user.user_metadata || {};
  const entry = {
    id: user.id,
    email: user.email,
    name: meta.full_name || meta.name || user.email.split('@')[0],
    avatar: meta.avatar_url || meta.picture || ''
  };
  const updated = [entry, ...profiles.filter((item) => item.email.toLowerCase() !== entry.email.toLowerCase())].slice(0, 5);
  try {
    localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(updated));
  } catch {}
  return updated;
}
