-- Tolv Daily Expense Reminder Push Notifications Migration (Idempotent)
-- 1. Stores per-user reminder toggle, IANA timezone, and last-sent dedup state.
-- 2. Stores per-device Web Push subscriptions protected by RLS.
-- 3. Provides service_role-only atomic claim/release RPCs enforcing the 8:00 PM local cutoff and once-per-day dedup.

create table if not exists public.reminder_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  timezone text not null default 'UTC',
  last_sent_local_date date,
  last_sent_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text not null default '',
  timezone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_reminder_preferences_enabled
  on public.reminder_preferences (user_id)
  where enabled = true;

create index if not exists idx_push_subscriptions_user_id
  on public.push_subscriptions (user_id);

alter table public.reminder_preferences enable row level security;
alter table public.push_subscriptions enable row level security;

do $$
begin
  if not exists (
    select 1
      from pg_policies
     where schemaname = 'public'
       and tablename = 'reminder_preferences'
       and policyname = 'Users manage own reminder preferences'
  ) then
    create policy "Users manage own reminder preferences"
      on public.reminder_preferences
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;

  if not exists (
    select 1
      from pg_policies
     where schemaname = 'public'
       and tablename = 'push_subscriptions'
       and policyname = 'Users manage own push subscriptions'
  ) then
    create policy "Users manage own push subscriptions"
      on public.push_subscriptions
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;

revoke all on table public.reminder_preferences, public.push_subscriptions from public, anon;
grant select, insert, update, delete on table public.reminder_preferences, public.push_subscriptions to authenticated;
grant all on table public.reminder_preferences, public.push_subscriptions to service_role;

drop function if exists public.claim_daily_expense_reminder(uuid, date, timestamptz, timestamptz);
create or replace function public.claim_daily_expense_reminder(
  p_user_id uuid,
  p_local_date date,
  p_cutoff_utc timestamptz,
  p_now_utc timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_pref public.reminder_preferences;
  v_has_subscription boolean := false;
  v_has_recent_expense boolean := false;
begin
  if p_user_id is null or p_local_date is null or p_cutoff_utc is null or p_now_utc is null then
    return jsonb_build_object('claimed', false, 'reason', 'invalid_args');
  end if;

  select *
    into v_pref
    from public.reminder_preferences
   where user_id = p_user_id
   for update;

  if not found or not v_pref.enabled then
    return jsonb_build_object('claimed', false, 'reason', 'disabled');
  end if;

  if v_pref.last_sent_local_date is not null and v_pref.last_sent_local_date = p_local_date then
    return jsonb_build_object('claimed', false, 'reason', 'already_sent_today');
  end if;

  if v_pref.last_sent_at is not null and v_pref.last_sent_at > (p_now_utc - interval '16 hours') then
    return jsonb_build_object('claimed', false, 'reason', 'sent_recently');
  end if;

  select exists (
    select 1
      from public.push_subscriptions
     where user_id = p_user_id
  ) into v_has_subscription;

  if not v_has_subscription then
    return jsonb_build_object('claimed', false, 'reason', 'no_subscriptions');
  end if;

  select exists (
    select 1
      from public.transactions
     where user_id = p_user_id
       and type = 'expense'
       and created_at >= p_cutoff_utc
       and created_at <= p_now_utc
  ) into v_has_recent_expense;

  if v_has_recent_expense then
    return jsonb_build_object('claimed', false, 'reason', 'expense_logged_after_cutoff');
  end if;

  update public.reminder_preferences
     set last_sent_local_date = p_local_date,
         last_sent_at = p_now_utc,
         updated_at = clock_timestamp()
   where user_id = p_user_id;

  return jsonb_build_object(
    'claimed', true,
    'prev_local_date', v_pref.last_sent_local_date,
    'prev_sent_at', v_pref.last_sent_at
  );
end;
$$;

drop function if exists public.release_daily_expense_reminder_claim(uuid, date, date, timestamptz);
create or replace function public.release_daily_expense_reminder_claim(
  p_user_id uuid,
  p_local_date date,
  p_prev_local_date date default null,
  p_prev_sent_at timestamptz default null
)
returns boolean
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_updated integer := 0;
begin
  if p_user_id is null or p_local_date is null then
    return false;
  end if;

  update public.reminder_preferences
     set last_sent_local_date = p_prev_local_date,
         last_sent_at = p_prev_sent_at,
         updated_at = clock_timestamp()
   where user_id = p_user_id
     and last_sent_local_date = p_local_date;

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

revoke all on function public.claim_daily_expense_reminder(uuid, date, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_daily_expense_reminder(uuid, date, timestamptz, timestamptz) to service_role;

revoke all on function public.release_daily_expense_reminder_claim(uuid, date, date, timestamptz) from public, anon, authenticated;
grant execute on function public.release_daily_expense_reminder_claim(uuid, date, date, timestamptz) to service_role;
