import { handleSchedule } from '@vercel/schedules';
import {
  REMINDER_MAX_STALE_MINUTES,
  buildReminderPushPayload,
  getLocalDateParts,
  getReminderCutoffUtc,
  isInReminderWindow,
  normalizeTimeZone,
  wasSentRecently
} from '../src/reminders.js';
import {
  getSupabaseAdminClient,
  isGonePushError,
  isMissingReminderSchemaError,
  resolveReminderServerConfig,
  sendWebPushNotification
} from './_remindersServer.js';

const PREFS_PAGE_SIZE = 500;

/**
 * Evaluates all enabled users against their local timezone window (21:30–22:29),
 * skips anyone who logged an expense at or after 20:00 local today, atomically claims
 * each due user once per local date, and sends Web Push notifications.
 */
export async function dispatchDueReminders({
  now = new Date(),
  scheduledAt = now,
  supabase,
  config,
  sendPush = sendWebPushNotification
} = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const scheduledDate = scheduledAt instanceof Date ? scheduledAt : new Date(scheduledAt);
  const summary = {
    checked: 0,
    inWindow: 0,
    claimed: 0,
    sent: 0,
    removedGone: 0,
    releasedClaims: 0,
    skippedStale: false,
    skippedReason: null
  };

  if (
    Number.isFinite(scheduledDate.getTime()) &&
    nowDate.getTime() - scheduledDate.getTime() > REMINDER_MAX_STALE_MINUTES * 60_000
  ) {
    summary.skippedStale = true;
    summary.skippedReason = 'stale_occurrence';
    return summary;
  }

  const nowIso = nowDate.toISOString();
  const payload = buildReminderPushPayload();

  for (let offset = 0; ; offset += PREFS_PAGE_SIZE) {
    const prefsRes = await supabase
      .from('reminder_preferences')
      .select('user_id, timezone, last_sent_local_date, last_sent_at')
      .eq('enabled', true)
      .order('user_id', { ascending: true })
      .range(offset, offset + PREFS_PAGE_SIZE - 1);

    if (isMissingReminderSchemaError(prefsRes.error)) {
      summary.skippedReason = 'schema_missing';
      return summary;
    }
    if (prefsRes.error) {
      throw prefsRes.error;
    }

    const rows = Array.isArray(prefsRes.data) ? prefsRes.data : [];
    for (const pref of rows) {
      if (!pref?.user_id) continue;
      summary.checked += 1;

      const tz = normalizeTimeZone(pref.timezone, 'UTC');
      if (!isInReminderWindow(nowDate, tz)) continue;
      summary.inWindow += 1;

      const parts = getLocalDateParts(nowDate, tz);
      if (pref.last_sent_local_date === parts.dateStr) continue;
      if (wasSentRecently(pref.last_sent_at, nowDate)) continue;

      const cutoffUtc = getReminderCutoffUtc(nowDate, tz);
      const claimRes = await supabase.rpc('claim_daily_expense_reminder', {
        p_user_id: pref.user_id,
        p_local_date: parts.dateStr,
        p_cutoff_utc: cutoffUtc.toISOString(),
        p_now_utc: nowIso
      });

      if (claimRes.error) {
        console.error('[reminder-dispatch] Claim RPC failed:', claimRes.error.message);
        continue;
      }

      const claim = claimRes.data;
      if (!claim?.claimed) continue;
      summary.claimed += 1;

      const subsRes = await supabase
        .from('push_subscriptions')
        .select('id, endpoint, p256dh, auth')
        .eq('user_id', pref.user_id);

      if (subsRes.error) {
        console.error('[reminder-dispatch] Subscription fetch failed:', subsRes.error.message);
        await supabase.rpc('release_daily_expense_reminder_claim', {
          p_user_id: pref.user_id,
          p_local_date: parts.dateStr,
          p_prev_local_date: claim.prev_local_date ?? null,
          p_prev_sent_at: claim.prev_sent_at ?? null
        });
        summary.releasedClaims += 1;
        continue;
      }

      const subs = Array.isArray(subsRes.data) ? subsRes.data : [];
      if (subs.length === 0) continue;

      let userSentCount = 0;
      let transientErrorCount = 0;

      for (const sub of subs) {
        try {
          await sendPush(sub, payload, config, { ttl: 3600 });
          userSentCount += 1;
          summary.sent += 1;
        } catch (err) {
          if (isGonePushError(err)) {
            await supabase
              .from('push_subscriptions')
              .delete()
              .eq('id', sub.id)
              .eq('user_id', pref.user_id);
            summary.removedGone += 1;
          } else {
            transientErrorCount += 1;
            console.error(
              '[reminder-dispatch] Push failed:',
              err?.statusCode || '',
              err?.message || err
            );
          }
        }
      }

      if (userSentCount === 0 && transientErrorCount > 0) {
        await supabase.rpc('release_daily_expense_reminder_claim', {
          p_user_id: pref.user_id,
          p_local_date: parts.dateStr,
          p_prev_local_date: claim.prev_local_date ?? null,
          p_prev_sent_at: claim.prev_sent_at ?? null
        });
        summary.releasedClaims += 1;
      }
    }

    if (rows.length < PREFS_PAGE_SIZE) break;
  }

  return summary;
}

export const POST = handleSchedule(async (metadata) => {
  const config = resolveReminderServerConfig();
  if (!config.hasSupabaseAdmin || !config.hasVapid) {
    console.warn(
      '[reminder-dispatch] Skipped: missing Supabase service key or VAPID environment variables'
    );
    return;
  }

  const supabase = getSupabaseAdminClient(config.supabaseUrl, config.serviceKey);
  const summary = await dispatchDueReminders({
    now: new Date(),
    scheduledAt: metadata.scheduledAt,
    supabase,
    config
  });

  console.log(`[reminder-dispatch] ${metadata.executionId}`, summary);
});
