/* eslint-disable no-restricted-globals */

const DEFAULT_NOTIFICATION_TITLE = "Log today's expenses";
const DEFAULT_NOTIFICATION_BODY =
  "Nothing logged since 8 PM — take a moment to wrap up today in Tolv.";
const DEFAULT_NOTIFICATION_URL = '/?quickAdd=true&type=expense';
const DEFAULT_NOTIFICATION_TAG = 'tolv-daily-expense-reminder';

function resolveSameOriginUrl(rawUrl) {
  try {
    const resolved = new URL(rawUrl || DEFAULT_NOTIFICATION_URL, self.location.origin);
    if (resolved.origin !== self.location.origin) return DEFAULT_NOTIFICATION_URL;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return DEFAULT_NOTIFICATION_URL;
  }
}

function parsePushPayload(event) {
  if (!event?.data) {
    return {
      title: DEFAULT_NOTIFICATION_TITLE,
      body: DEFAULT_NOTIFICATION_BODY,
      url: DEFAULT_NOTIFICATION_URL,
      tag: DEFAULT_NOTIFICATION_TAG
    };
  }
  try {
    const json = event.data.json();
    if (json && typeof json === 'object') {
      return {
        title: typeof json.title === 'string' && json.title.trim() ? json.title : DEFAULT_NOTIFICATION_TITLE,
        body: typeof json.body === 'string' && json.body.trim() ? json.body : DEFAULT_NOTIFICATION_BODY,
        url: resolveSameOriginUrl(json.url),
        tag: typeof json.tag === 'string' && json.tag.trim() ? json.tag : DEFAULT_NOTIFICATION_TAG
      };
    }
  } catch {}
  try {
    const text = event.data.text();
    if (text && text.trim()) {
      return {
        title: DEFAULT_NOTIFICATION_TITLE,
        body: text.trim(),
        url: DEFAULT_NOTIFICATION_URL,
        tag: DEFAULT_NOTIFICATION_TAG
      };
    }
  } catch {}
  return {
    title: DEFAULT_NOTIFICATION_TITLE,
    body: DEFAULT_NOTIFICATION_BODY,
    url: DEFAULT_NOTIFICATION_URL,
    tag: DEFAULT_NOTIFICATION_TAG
  };
}

self.addEventListener('push', (event) => {
  const payload = parsePushPayload(event);
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/logo.png',
      badge: '/logo.png',
      tag: payload.tag,
      renotify: false,
      data: { url: payload.url }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification?.close();
  const targetPath = resolveSameOriginUrl(event.notification?.data?.url);

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windowClients) => {
      for (const client of windowClients) {
        if (!client || typeof client.url !== 'string') continue;
        try {
          if (new URL(client.url).origin === self.location.origin) {
            if (typeof client.postMessage === 'function') {
              client.postMessage({ type: 'TOLV_OPEN_QUICK_ADD', url: targetPath });
            }
            if (typeof client.focus === 'function') {
              return client.focus();
            }
          }
        } catch {}
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetPath);
      }
      return undefined;
    })
  );
});
