import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import {
  detectLocalTimeZone,
  getNotificationPermission,
  isIosBrowserNotInstalled,
  isReminderDeviceSupported,
  normalizeTimeZone,
  urlBase64ToUint8Array
} from '../reminders';
import { playDelete, playError, playSuccess } from '../sounds';

const REMINDER_CACHE_KEY_PREFIX = 'tolv_reminder_status_v1:';
const REMINDER_CACHE_TTL_MS = 6 * 60 * 60_000;
const REMINDER_UNCONFIGURED_TTL_MS = 5 * 60_000;
const REMINDER_REFRESH_COOLDOWN_MS = 15 * 60_000;

function readCachedReminderStatus(userId) {
  if (!userId || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${REMINDER_CACHE_KEY_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.syncedAt !== 'number' || !Number.isFinite(parsed.syncedAt)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedReminderStatus(userId, payload) {
  if (!userId || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      `${REMINDER_CACHE_KEY_PREFIX}${userId}`,
      JSON.stringify({
        configured: Boolean(payload.configured),
        schemaReady: payload.schemaReady !== false,
        vapidPublicKey: payload.vapidPublicKey || null,
        enabled: Boolean(payload.enabled),
        deviceSubscribed: Boolean(payload.deviceSubscribed),
        subscriptionCount: Number(payload.subscriptionCount) || 0,
        timezone: payload.timezone || 'UTC',
        lastSentLocalDate: payload.lastSentLocalDate || null,
        syncedAt: typeof payload.syncedAt === 'number' ? payload.syncedAt : Date.now()
      })
    );
  } catch {}
}

function isReminderCacheFresh(cached, nowMs = Date.now()) {
  if (!cached || typeof cached.syncedAt !== 'number') return false;
  const ttl =
    cached.configured && cached.schemaReady !== false
      ? REMINDER_CACHE_TTL_MS
      : REMINDER_UNCONFIGURED_TTL_MS;
  return nowMs - cached.syncedAt < ttl;
}

async function getAccessToken(fallbackToken = '') {
  try {
    if (supabase?.auth?.getSession) {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) return data.session.access_token;
    }
  } catch {}
  return fallbackToken || '';
}

async function getExistingPushSubscription() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg?.pushManager) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

async function waitForServiceWorkerReady(timeoutMs = 6000) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    throw new Error('Service workers are not available in this browser.');
  }
  const existing = await navigator.serviceWorker.getRegistration().catch(() => null);
  if (existing?.active) return existing;

  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => {
      setTimeout(
        () => reject(new Error('Service worker is not active yet. Reload once or use the production app.')),
        timeoutMs
      );
    })
  ]);
}

export function useReminderSync({ session, userId, mountedRef, showToast }) {
  const localTimezone = detectLocalTimeZone();
  const [state, setState] = useState(() => {
    const cached = readCachedReminderStatus(userId);
    const hasFreshCache = isReminderCacheFresh(cached);
    return {
      loading: Boolean(userId) && !hasFreshCache,
      loaded: hasFreshCache,
      busy: false,
      testing: false,
      supported: isReminderDeviceSupported(),
      iosNeedsInstall: isIosBrowserNotInstalled(),
      permission: getNotificationPermission(),
      configured: hasFreshCache ? Boolean(cached.configured) : false,
      schemaReady: hasFreshCache ? cached.schemaReady !== false : true,
      vapidPublicKey: hasFreshCache ? cached.vapidPublicKey || null : null,
      enabled: hasFreshCache ? Boolean(cached.enabled) : false,
      deviceSubscribed: hasFreshCache ? Boolean(cached.deviceSubscribed) : false,
      subscriptionCount: hasFreshCache ? Number(cached.subscriptionCount) || 0 : 0,
      timezone: hasFreshCache ? normalizeTimeZone(cached.timezone, localTimezone) : localTimezone,
      localTimezone,
      lastSentLocalDate: hasFreshCache ? cached.lastSentLocalDate || null : null,
      error: ''
    };
  });

  const lastCheckAtRef = useRef(0);
  const endpointRef = useRef('');
  const sessionTokenRef = useRef(session?.access_token || '');
  const stateSnapshotRef = useRef(state);

  useEffect(() => {
    sessionTokenRef.current = session?.access_token || '';
  }, [session?.access_token]);

  useEffect(() => {
    stateSnapshotRef.current = state;
  }, [state]);

  const syncReminderStatus = useCallback(
    async ({ force = false } = {}) => {
      if (!userId) return null;
      const detectedTz = detectLocalTimeZone();
      const supported = isReminderDeviceSupported();
      const iosNeedsInstall = isIosBrowserNotInstalled();
      const permission = getNotificationPermission();

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (mountedRef.current) {
          setState((prev) => ({
            ...prev,
            loading: false,
            supported,
            iosNeedsInstall,
            permission,
            localTimezone: detectedTz
          }));
        }
        return null;
      }

      const nowMs = Date.now();
      const cached = readCachedReminderStatus(userId);
      const cacheFresh = isReminderCacheFresh(cached, nowMs);

      if (!force && cacheFresh) {
        const cachedTz = normalizeTimeZone(cached.timezone, detectedTz);
        const existingSub = supported ? await getExistingPushSubscription() : null;
        const currentEndpoint = existingSub?.endpoint || '';
        endpointRef.current = currentEndpoint;

        let effectiveTimezone = cachedTz;
        if (cached.schemaReady !== false && cached.enabled && detectedTz && cachedTz !== detectedTz) {
          const token = await getAccessToken(sessionTokenRef.current);
          if (token) {
            try {
              const patchRes = await fetch('/api/reminders', {
                method: 'PATCH',
                headers: {
                  Authorization: `Bearer ${token}`,
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  timezone: detectedTz,
                  ...(currentEndpoint ? { endpoint: currentEndpoint } : {})
                })
              });
              if (patchRes.ok) {
                effectiveTimezone = detectedTz;
                writeCachedReminderStatus(userId, {
                  ...cached,
                  timezone: detectedTz,
                  deviceSubscribed: Boolean(currentEndpoint) && Boolean(cached.deviceSubscribed),
                  syncedAt: nowMs
                });
              }
            } catch {}
          }
        }

        lastCheckAtRef.current = nowMs;
        if (mountedRef.current) {
          setState((prev) => ({
            ...prev,
            loading: false,
            loaded: true,
            supported,
            iosNeedsInstall,
            permission,
            configured: Boolean(cached.configured),
            schemaReady: cached.schemaReady !== false,
            vapidPublicKey: cached.vapidPublicKey || null,
            enabled: Boolean(cached.enabled),
            deviceSubscribed: Boolean(currentEndpoint) && Boolean(cached.deviceSubscribed),
            subscriptionCount: Number(cached.subscriptionCount) || 0,
            timezone: effectiveTimezone,
            localTimezone: detectedTz,
            lastSentLocalDate: cached.lastSentLocalDate || null,
            error: ''
          }));
        }
        return cached;
      }

      if (!force && nowMs - lastCheckAtRef.current < REMINDER_REFRESH_COOLDOWN_MS) {
        return null;
      }
      lastCheckAtRef.current = nowMs;

      try {
        const token = await getAccessToken(sessionTokenRef.current);
        if (!token) {
          if (mountedRef.current) setState((prev) => ({ ...prev, loading: false }));
          return null;
        }

        const existingSub = supported ? await getExistingPushSubscription() : null;
        const currentEndpoint = existingSub?.endpoint || '';
        endpointRef.current = currentEndpoint;

        const headers = { Authorization: `Bearer ${token}` };
        if (currentEndpoint) headers['X-Push-Endpoint'] = currentEndpoint;

        const res = await fetch('/api/reminders', {
          method: 'GET',
          cache: 'no-store',
          headers
        });
        const data = await res.json().catch(() => null);
        if (!mountedRef.current) return null;
        if (!res.ok || !data) {
          setState((prev) => ({
            ...prev,
            loading: false,
            loaded: true,
            supported,
            iosNeedsInstall,
            permission,
            localTimezone: detectedTz,
            error: data?.error || ''
          }));
          return null;
        }

        let effectiveTimezone = normalizeTimeZone(data.timezone, detectedTz);
        if (data.schemaReady && data.enabled && detectedTz && effectiveTimezone !== detectedTz) {
          try {
            const patchRes = await fetch('/api/reminders', {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                timezone: detectedTz,
                ...(currentEndpoint ? { endpoint: currentEndpoint } : {})
              })
            });
            if (patchRes.ok) {
              effectiveTimezone = detectedTz;
            }
          } catch {}
        }

        const normalizedPayload = {
          configured: Boolean(data.configured),
          schemaReady: data.schemaReady !== false,
          vapidPublicKey: data.vapidPublicKey || null,
          enabled: Boolean(data.enabled),
          deviceSubscribed: Boolean(data.deviceSubscribed),
          subscriptionCount: Number(data.subscriptionCount) || 0,
          timezone: effectiveTimezone,
          lastSentLocalDate: data.lastSentLocalDate || null,
          syncedAt: Date.now()
        };
        writeCachedReminderStatus(userId, normalizedPayload);

        if (!mountedRef.current) return null;
        setState((prev) => ({
          ...prev,
          loading: false,
          loaded: true,
          supported,
          iosNeedsInstall,
          permission,
          configured: normalizedPayload.configured,
          schemaReady: normalizedPayload.schemaReady,
          vapidPublicKey: normalizedPayload.vapidPublicKey,
          enabled: normalizedPayload.enabled,
          deviceSubscribed: normalizedPayload.deviceSubscribed,
          subscriptionCount: normalizedPayload.subscriptionCount,
          timezone: normalizedPayload.timezone,
          localTimezone: detectedTz,
          lastSentLocalDate: normalizedPayload.lastSentLocalDate,
          error: ''
        }));
        return data;
      } catch {
        if (mountedRef.current) {
          setState((prev) => ({
            ...prev,
            loading: false,
            loaded: true,
            supported,
            iosNeedsInstall,
            permission,
            localTimezone: detectedTz
          }));
        }
        return null;
      }
    },
    [userId, mountedRef]
  );

  useEffect(() => {
    if (!userId) return undefined;
    lastCheckAtRef.current = 0;
    syncReminderStatus({ force: false });

    const onResume = () => {
      if (document.visibilityState === 'visible') {
        syncReminderStatus({ force: false });
      }
    };
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [userId, syncReminderStatus]);

  const enableReminders = useCallback(async () => {
    if (!userId) return false;
    const supported = isReminderDeviceSupported();
    const iosNeedsInstall = isIosBrowserNotInstalled();
    if (!supported) {
      playError();
      const msg = iosNeedsInstall
        ? 'Install Tolv to your Home Screen to enable reminders on iOS.'
        : 'Push notifications are not supported in this browser.';
      setState((prev) => ({ ...prev, supported, iosNeedsInstall, error: msg }));
      showToast?.(msg);
      return false;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      playError();
      showToast?.('Offline · Reconnect to enable reminders.');
      return false;
    }

    setState((prev) => ({ ...prev, busy: true, error: '' }));
    try {
      const token = await getAccessToken(sessionTokenRef.current);
      if (!token) throw new Error('Sign in again to enable reminders.');

      let vapidKey = state.vapidPublicKey;
      if (!vapidKey || !state.loaded) {
        const refreshed = await syncReminderStatus({ force: true });
        if (refreshed?.schemaReady === false) {
          throw new Error('Run Supabase migration 011 to enable reminders.');
        }
        vapidKey = refreshed?.vapidPublicKey || null;
      }
      if (!vapidKey) {
        throw new Error('Push notifications are not configured on the server yet.');
      }

      let permission = getNotificationPermission();
      if (permission === 'default') {
        permission = await Notification.requestPermission();
      }
      if (permission !== 'granted') {
        const msg =
          permission === 'denied'
            ? 'Notifications are blocked — allow them in browser/device settings.'
            : 'Notification permission was dismissed.';
        if (mountedRef.current) {
          setState((prev) => ({ ...prev, busy: false, permission, error: msg }));
        }
        playError();
        showToast?.(msg);
        return false;
      }

      const reg = await waitForServiceWorkerReady();
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidKey)
        });
      }

      const subJson = sub.toJSON();
      const tz = detectLocalTimeZone();
      const res = await fetch('/api/reminders', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ subscription: subJson, timezone: tz })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to save reminder subscription.');
      }

      endpointRef.current = subJson?.endpoint || '';
      const nextSubCount = Math.max(stateSnapshotRef.current.subscriptionCount, 1);
      writeCachedReminderStatus(userId, {
        configured: true,
        schemaReady: true,
        vapidPublicKey: vapidKey,
        enabled: true,
        deviceSubscribed: true,
        subscriptionCount: nextSubCount,
        timezone: tz,
        lastSentLocalDate: stateSnapshotRef.current.lastSentLocalDate,
        syncedAt: Date.now()
      });

      if (mountedRef.current) {
        setState((prev) => ({
          ...prev,
          busy: false,
          loaded: true,
          permission: 'granted',
          configured: true,
          schemaReady: true,
          vapidPublicKey: vapidKey,
          enabled: true,
          deviceSubscribed: true,
          subscriptionCount: nextSubCount,
          timezone: tz,
          localTimezone: tz,
          error: ''
        }));
      }
      playSuccess('save');
      showToast?.(`Daily reminder on · 9:30 PM (${tz})`);
      return true;
    } catch (err) {
      const msg = String(err?.message || 'Unable to enable reminders.');
      if (mountedRef.current) {
        setState((prev) => ({ ...prev, busy: false, error: msg }));
      }
      playError();
      showToast?.(msg);
      return false;
    }
  }, [userId, state.vapidPublicKey, state.loaded, mountedRef, syncReminderStatus, showToast]);

  const disableReminders = useCallback(async () => {
    if (!userId) return false;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      playError();
      showToast?.('Offline · Reconnect to turn off reminders.');
      return false;
    }

    setState((prev) => ({ ...prev, busy: true, error: '' }));
    try {
      const token = await getAccessToken(sessionTokenRef.current);
      const sub = isReminderDeviceSupported() ? await getExistingPushSubscription() : null;
      const endpoint = sub?.endpoint || endpointRef.current || '';

      if (token) {
        const res = await fetch('/api/reminders', {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ endpoint, disable: true })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(data?.error || 'Unable to disable reminders.');
        }
      }

      if (sub) {
        await sub.unsubscribe().catch(() => {});
      }
      endpointRef.current = '';

      const nextSubCount = Math.max(0, stateSnapshotRef.current.subscriptionCount - (endpoint ? 1 : 0));
      writeCachedReminderStatus(userId, {
        configured: stateSnapshotRef.current.configured,
        schemaReady: stateSnapshotRef.current.schemaReady,
        vapidPublicKey: stateSnapshotRef.current.vapidPublicKey,
        enabled: false,
        deviceSubscribed: false,
        subscriptionCount: nextSubCount,
        timezone: stateSnapshotRef.current.timezone,
        lastSentLocalDate: stateSnapshotRef.current.lastSentLocalDate,
        syncedAt: Date.now()
      });

      if (mountedRef.current) {
        setState((prev) => ({
          ...prev,
          busy: false,
          enabled: false,
          deviceSubscribed: false,
          subscriptionCount: nextSubCount,
          error: ''
        }));
      }
      playDelete();
      showToast?.('Daily reminder turned off');
      return true;
    } catch (err) {
      const msg = String(err?.message || 'Unable to turn off reminders.');
      if (mountedRef.current) {
        setState((prev) => ({ ...prev, busy: false, error: msg }));
      }
      playError();
      showToast?.(msg);
      return false;
    }
  }, [userId, mountedRef, showToast]);

  const sendTestReminder = useCallback(async () => {
    if (!userId) return false;
    setState((prev) => ({ ...prev, testing: true, error: '' }));
    try {
      const token = await getAccessToken(sessionTokenRef.current);
      if (!token) throw new Error('Sign in again to test reminders.');
      const sub = await getExistingPushSubscription();
      const endpoint = sub?.endpoint || endpointRef.current || '';
      if (!endpoint) throw new Error('Enable reminders on this device first.');

      const res = await fetch('/api/reminders', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          action: 'test',
          endpoint,
          timezone: detectLocalTimeZone()
        })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (res.status === 410 && sub) {
          await sub.unsubscribe().catch(() => {});
          writeCachedReminderStatus(userId, {
            ...stateSnapshotRef.current,
            deviceSubscribed: false,
            syncedAt: Date.now()
          });
          if (mountedRef.current) {
            setState((prev) => ({ ...prev, deviceSubscribed: false }));
          }
        }
        throw new Error(data?.error || 'Could not send test notification.');
      }

      if (mountedRef.current) {
        setState((prev) => ({ ...prev, testing: false, error: '' }));
      }
      playSuccess('save');
      showToast?.('Test notification sent');
      return true;
    } catch (err) {
      const msg = String(err?.message || 'Could not send test notification.');
      if (mountedRef.current) {
        setState((prev) => ({ ...prev, testing: false, error: msg }));
      }
      playError();
      showToast?.(msg);
      return false;
    }
  }, [userId, mountedRef, showToast]);

  const cleanupDevicePushOnSignOut = useCallback(async () => {
    try {
      const sub = await getExistingPushSubscription();
      const endpoint = sub?.endpoint || endpointRef.current || '';
      if (userId) {
        const cached = readCachedReminderStatus(userId);
        if (cached) {
          writeCachedReminderStatus(userId, {
            ...cached,
            deviceSubscribed: false,
            syncedAt: Date.now()
          });
        }
      }
      if (!endpoint) return;
      const token = await getAccessToken(sessionTokenRef.current);
      if (token && (typeof navigator === 'undefined' || navigator.onLine)) {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 2000) : null;
        try {
          await fetch('/api/reminders', {
            method: 'DELETE',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ endpoint, disable: false }),
            signal: controller?.signal
          });
        } catch {} finally {
          if (timer) clearTimeout(timer);
        }
      }
      if (sub) await sub.unsubscribe().catch(() => {});
      endpointRef.current = '';
    } catch {}
  }, [userId]);

  return {
    reminderState: state,
    syncReminderStatus,
    enableReminders,
    disableReminders,
    sendTestReminder,
    cleanupDevicePushOnSignOut
  };
}