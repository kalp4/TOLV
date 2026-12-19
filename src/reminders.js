export const REMINDER_TARGET_HOUR = 21;
export const REMINDER_TARGET_MINUTE = 30;
export const REMINDER_WINDOW_MINUTES = 60;
export const REMINDER_CUTOFF_HOUR = 20;
export const REMINDER_CUTOFF_MINUTE = 0;
export const REMINDER_DEDUP_MIN_HOURS = 16;
export const REMINDER_MAX_STALE_MINUTES = 45;

export const REMINDER_NOTIFICATION_TAG = 'tolv-daily-expense-reminder';
export const REMINDER_NOTIFICATION_URL = '/?quickAdd=true&type=expense';
export const REMINDER_NOTIFICATION_TITLE = "Log today's expenses";
export const REMINDER_NOTIFICATION_BODY =
  "Nothing logged since 8 PM — take a moment to wrap up today in Tolv.";

const BASE64URL_PATTERN = /^[A-Za-z0-9\-_+=]{8,512}$/;

/**
 * Checks whether a value is a valid IANA timezone identifier supported by Intl.
 */
export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string') return false;
  const trimmed = timeZone.trim();
  if (!trimmed || trimmed.length > 100) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

/**
 * Normalizes a timezone identifier to a valid trimmed IANA string or fallback.
 */
export function normalizeTimeZone(timeZone, fallback = 'UTC') {
  if (isValidTimeZone(timeZone)) return timeZone.trim();
  return isValidTimeZone(fallback) ? fallback.trim() : 'UTC';
}

/**
 * Returns the runtime's local IANA timezone identifier.
 */
export function detectLocalTimeZone() {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (isValidTimeZone(resolved)) return resolved.trim();
  } catch {}
  return 'UTC';
}

/**
 * Extracts calendar and clock parts for `date` inside `timeZone` using 24-hour (h23) cycle.
 */
export function getLocalDateParts(date = new Date(), timeZone = 'UTC') {
  const safeDate = date instanceof Date ? date : new Date(date);
  const safeTz = normalizeTimeZone(timeZone);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });

  const partsMap = {};
  for (const part of formatter.formatToParts(safeDate)) {
    if (part.type !== 'literal') {
      partsMap[part.type] = part.value;
    }
  }

  const year = Number(partsMap.year);
  const month = Number(partsMap.month);
  const day = Number(partsMap.day);
  const rawHour = Number(partsMap.hour);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(partsMap.minute);
  const second = Number(partsMap.second);
  const dateStr = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateStr,
    minutesOfDay: hour * 60 + minute
  };
}

/**
 * Converts a local wall-clock date/time in `timeZone` into its corresponding UTC Date.
 * Uses iterative offset refinement so DST transitions and fractional-hour zones resolve accurately.
 */
export function getLocalTimeAsUtc(dateStr, hour, minute, timeZone = 'UTC') {
  const safeTz = normalizeTimeZone(timeZone);
  const [year, month, day] = String(dateStr).split('-').map(Number);
  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guessMs = targetAsUtcMs;

  for (let i = 0; i < 3; i += 1) {
    const parts = getLocalDateParts(new Date(guessMs), safeTz);
    const renderedAsUtcMs = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
      0
    );
    const diffMs = targetAsUtcMs - renderedAsUtcMs;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }

  return new Date(guessMs);
}

/**
 * Returns true when `now` falls inside the local reminder delivery window (default 21:30–22:29).
 */
export function isInReminderWindow(
  now = new Date(),
  timeZone = 'UTC',
  {
    targetHour = REMINDER_TARGET_HOUR,
    targetMinute = REMINDER_TARGET_MINUTE,
    windowMinutes = REMINDER_WINDOW_MINUTES
  } = {}
) {
  const parts = getLocalDateParts(now, timeZone);
  const startMinute = targetHour * 60 + targetMinute;
  const endMinute = startMinute + windowMinutes;
  return parts.minutesOfDay >= startMinute && parts.minutesOfDay < endMinute;
}

/**
 * Computes the UTC Date representing today's expense cutoff (default 20:00) in `timeZone`.
 */
export function getReminderCutoffUtc(
  now = new Date(),
  timeZone = 'UTC',
  { cutoffHour = REMINDER_CUTOFF_HOUR, cutoffMinute = REMINDER_CUTOFF_MINUTE } = {}
) {
  const parts = getLocalDateParts(now, timeZone);
  return getLocalTimeAsUtc(parts.dateStr, cutoffHour, cutoffMinute, timeZone);
}

/**
 * Checks whether any expense transaction was logged at or after today's local cutoff up to `now`.
 */
export function hasExpenseSinceCutoff(
  transactions,
  now = new Date(),
  timeZone = 'UTC',
  { cutoffHour = REMINDER_CUTOFF_HOUR, cutoffMinute = REMINDER_CUTOFF_MINUTE } = {}
) {
  if (!Array.isArray(transactions) || transactions.length === 0) return false;
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const cutoffMs = getReminderCutoffUtc(nowDate, timeZone, { cutoffHour, cutoffMinute }).getTime();

  return transactions.some((tx) => {
    if (!tx || tx.type !== 'expense' || !tx.created_at) return false;
    const txMs = Date.parse(tx.created_at);
    return Number.isFinite(txMs) && txMs >= cutoffMs && txMs <= nowMs;
  });
}

/**
 * Checks whether a timestamp string is within the dedup cooldown window relative to `now`.
 */
export function wasSentRecently(lastSentAt, now = new Date(), minHours = REMINDER_DEDUP_MIN_HOURS) {
  if (!lastSentAt) return false;
  const lastMs = Date.parse(lastSentAt);
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  if (!Number.isFinite(lastMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - lastMs < minHours * 60 * 60 * 1000;
}

/**
 * Validates that a Web Push subscription endpoint is a well-formed HTTPS URL.
 */
export function isPushEndpointUrl(endpoint) {
  if (typeof endpoint !== 'string') return false;
  const trimmed = endpoint.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Validates a Web Push subscription key (`p256dh` or `auth`).
 */
export function isValidBase64UrlKey(value) {
  if (typeof value !== 'string') return false;
  return BASE64URL_PATTERN.test(value.trim());
}

/**
 * Returns true when running in an iOS browser tab that is not installed to the Home Screen.
 */
export function isIosBrowserNotInstalled() {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIos) return false;
  const isStandalone = Boolean(
    window.navigator?.standalone ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
  );
  return !isStandalone;
}

/**
 * Returns true when the current environment supports Service Worker + Push + Notification APIs.
 */
export function isReminderDeviceSupported() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return Boolean(
    'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
  );
}

/**
 * Returns the current browser Notification permission ('granted' | 'denied' | 'default' | 'unsupported').
 */
export function getNotificationPermission() {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission || 'default';
}

/**
 * Converts a URL-safe base64 VAPID public key into a Uint8Array for PushManager.subscribe().
 */
export function urlBase64ToUint8Array(base64String) {
  const clean = String(base64String || '').trim();
  const padding = '='.repeat((4 - (clean.length % 4)) % 4);
  const base64 = (clean + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

/**
 * Builds the standard daily reminder push notification payload.
 */
export function buildReminderPushPayload() {
  return {
    title: REMINDER_NOTIFICATION_TITLE,
    body: REMINDER_NOTIFICATION_BODY,
    url: REMINDER_NOTIFICATION_URL,
    tag: REMINDER_NOTIFICATION_TAG
  };
}

/**
 * Builds a test push notification payload including the active timezone.
 */
export function buildTestPushPayload(timeZone = 'UTC') {
  const safeTz = normalizeTimeZone(timeZone);
  return {
    title: 'Tolv reminders are on',
    body: `You'll get a nudge around 9:30 PM (${safeTz}) if nothing is logged after 8 PM.`,
    url: REMINDER_NOTIFICATION_URL,
    tag: 'tolv-reminder-test'
  };
}
