-- Tolv Unified Database Schema & Migrations (000 through 011 Combined, Idempotent)
-- Combines all Supabase migrations (000_baseline_schema_reference.sql through 011_daily_expense_reminders.sql)
-- into a single idempotent SQL script safe to run on either a brand-new or an existing Supabase database.
-- Note: Legacy/mutable RPCs are dropped and recreated with refreshed grants so re-running never triggers PostgreSQL 42P13.

create extension if not exists pgcrypto;

-- ============================================================================
-- 1. Core Tables & Additive Column Migrations (000, 001, 003, 004, 005, 007)
-- ============================================================================

create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  currency text not null default '₹',
  shortcut_token text unique,
  theme_prefs jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.wallets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  type text not null default 'UPI / Wallet',
  balance numeric not null default 0,
  color text,
  icon text,
  currency text,
  created_at timestamptz not null default now()
);

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  type text not null check (type in ('expense', 'income')),
  icon text,
  color text,
  monthly_budget numeric,
  created_at timestamptz not null default now()
);

create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  wallet_id uuid not null references public.wallets(id) on delete cascade,
  to_wallet_id uuid references public.wallets(id) on delete set null,
  category_id uuid references public.categories(id) on delete set null,
  type text not null check (type in ('expense', 'income', 'transfer')),
  amount numeric not null check (amount > 0),
  to_amount numeric,
  my_share numeric check (my_share is null or (my_share >= 0 and my_share <= amount)),
  split_parent_id uuid references public.transactions(id) on delete set null,
  note text default '',
  source text not null default 'app',
  created_at timestamptz not null default now()
);

-- Ensure columns added across optional migrations exist on older databases
alter table public.transactions
  add column if not exists my_share numeric,
  add column if not exists split_parent_id uuid references public.transactions(id) on delete set null,
  add column if not exists to_amount numeric;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'transactions_my_share_non_negative'
       and conrelid = 'public.transactions'::regclass
  ) then
    alter table public.transactions
      add constraint transactions_my_share_non_negative
      check (my_share is null or (my_share >= 0 and my_share <= amount));
  end if;
end $$;

alter table public.wallets
  add column if not exists currency text;

alter table public.categories
  add column if not exists monthly_budget numeric;

alter table public.user_settings
  add column if not exists theme_prefs jsonb;

-- O(1) Sync Revision Table (007, 008)
create table if not exists public.user_sync_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0,
  updated_at timestamptz not null default now()
);

insert into public.user_sync_state (user_id, revision, updated_at)
select id, 1, now()
  from auth.users
on conflict (user_id) do nothing;

-- ============================================================================
-- 2. Row-Level Security, Policies & Table Grants (000, 007, 008)
-- ============================================================================

alter table public.user_settings enable row level security;
alter table public.wallets enable row level security;
alter table public.categories enable row level security;
alter table public.transactions enable row level security;
alter table public.user_sync_state enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'user_settings' and policyname = 'Users manage own settings'
  ) then
    create policy "Users manage own settings"
      on public.user_settings
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'wallets' and policyname = 'Users manage own wallets'
  ) then
    create policy "Users manage own wallets"
      on public.wallets
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'categories' and policyname = 'Users manage own categories'
  ) then
    create policy "Users manage own categories"
      on public.categories
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'transactions' and policyname = 'Users manage own transactions'
  ) then
    create policy "Users manage own transactions"
      on public.transactions
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'user_sync_state' and policyname = 'Users manage own sync state'
  ) then
    create policy "Users manage own sync state"
      on public.user_sync_state
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;

grant select, insert, update, delete on table public.user_settings, public.wallets, public.categories, public.transactions to authenticated;
grant all on table public.user_settings, public.wallets, public.categories, public.transactions to service_role;

revoke all on table public.user_sync_state from public, anon;
grant select, insert, update on table public.user_sync_state to authenticated;
grant all on table public.user_sync_state to service_role;

-- ============================================================================
-- 3. Indexes (001, 002, 005, 007)
-- ============================================================================

create index if not exists idx_transactions_split_parent_id
  on public.transactions (split_parent_id)
  where split_parent_id is not null;

create index if not exists idx_transactions_user_created
  on public.transactions (user_id, created_at desc);

create index if not exists idx_wallets_user_created
  on public.wallets (user_id, created_at asc);

create index if not exists idx_categories_user_created
  on public.categories (user_id, created_at asc);

create index if not exists idx_user_settings_shortcut_token
  on public.user_settings (shortcut_token)
  where shortcut_token is not null;

-- ============================================================================
-- 4. O(1) Sync Revision Triggers (007)
-- ============================================================================

create or replace function public._velo_trg_bump_sync_state()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid;
begin
  if TG_OP = 'DELETE' then
    v_uid := OLD.user_id;
    if v_uid is not null and exists (select 1 from auth.users where id = v_uid) then
      insert into public.user_sync_state (user_id, revision, updated_at)
      values (v_uid, 1, clock_timestamp())
      on conflict (user_id) do update
        set revision = public.user_sync_state.revision + 1,
            updated_at = clock_timestamp();
    end if;
    return OLD;
  end if;

  v_uid := NEW.user_id;
  if v_uid is not null then
    insert into public.user_sync_state (user_id, revision, updated_at)
    values (v_uid, 1, clock_timestamp())
    on conflict (user_id) do update
      set revision = public.user_sync_state.revision + 1,
          updated_at = clock_timestamp();
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_velo_wallets_sync_state on public.wallets;
create trigger trg_velo_wallets_sync_state
  after insert or update or delete on public.wallets
  for each row execute function public._velo_trg_bump_sync_state();

drop trigger if exists trg_velo_categories_sync_state on public.categories;
create trigger trg_velo_categories_sync_state
  after insert or update or delete on public.categories
  for each row execute function public._velo_trg_bump_sync_state();

drop trigger if exists trg_velo_user_settings_sync_state on public.user_settings;
create trigger trg_velo_user_settings_sync_state
  after insert or update or delete on public.user_settings
  for each row execute function public._velo_trg_bump_sync_state();

drop trigger if exists trg_velo_transactions_sync_state on public.transactions;
create trigger trg_velo_transactions_sync_state
  after insert or update or delete on public.transactions
  for each row execute function public._velo_trg_bump_sync_state();

-- ============================================================================
-- 5. Keep-Alive Health Check RPC (000)
-- ============================================================================
-- Guarded with to_regprocedure so existing databases keeping an older keep_alive_ping() return type never hit SQL 42P13.

do $mig$
begin
  if to_regprocedure('public.keep_alive_ping()') is null then
    execute $fn$
      create function public.keep_alive_ping()
      returns jsonb
      language sql
      security definer
      set search_path to 'public', 'pg_temp'
      as $body$
        select jsonb_build_object('ok', (select 1) = 1, 'ts', now());
      $body$;
    $fn$;
  end if;

  if to_regprocedure('public.keep_alive_ping()') is not null then
    execute 'grant execute on function public.keep_alive_ping() to anon, authenticated, service_role';
  end if;
end $mig$;

-- ============================================================================
-- 6. Internal Ledger Helpers (005, 007, 009, 010)
-- ============================================================================

drop function if exists public._velo_transfer_receive_amount(numeric, numeric, text);
create or replace function public._velo_transfer_receive_amount(
  p_amount numeric,
  p_to_amount numeric,
  p_note text
)
returns numeric
language sql
immutable
as $$
  select round(
    coalesce(
      case when p_to_amount is not null and p_to_amount > 0 then p_to_amount else null end,
      nullif(substring(coalesce(p_note, '') from '\[recv:([0-9]+(?:\.[0-9]+)?)\]'), '')::numeric,
      coalesce(p_amount, 0)
    )::numeric,
    3
  );
$$;

revoke execute on function public._velo_transfer_receive_amount(numeric, numeric, text) from public, anon;
grant execute on function public._velo_transfer_receive_amount(numeric, numeric, text) to authenticated, service_role;

drop function if exists public._velo_has_legacy_balance_trigger();
drop function if exists public._velo_has_legacy_balance_trigger(text);
create or replace function public._velo_has_legacy_balance_trigger(
  p_event text default null
)
returns boolean
language sql
security definer
set search_path to 'public', 'pg_catalog', 'pg_temp'
stable
as $$
  select exists (
    select 1
      from pg_trigger t
      join pg_proc p on p.oid = t.tgfoid
     where t.tgrelid = 'public.transactions'::regclass
       and not t.tgisinternal
       and t.tgenabled <> 'D'
       and t.tgname <> 'trg_velo_transactions_sync_state'
       and (
         p_event is null
         or (upper(p_event) = 'INSERT' and (t.tgtype & 4) <> 0)
         or (upper(p_event) = 'UPDATE' and (t.tgtype & 16) <> 0)
         or (upper(p_event) = 'DELETE' and (t.tgtype & 8) <> 0)
       )
       and (
         t.tgname in (
           'trg_update_wallet_balance',
           'update_wallet_balance',
           'sync_wallet_balance',
           'transactions_balance_trigger',
           'wallet_balance_trigger',
           'on_transaction_balance_change'
         )
         or p.prosrc ~* '\mupdate\s+(?:public\.)?wallets\M'
       )
  );
$$;

revoke execute on function public._velo_has_legacy_balance_trigger(text) from public, anon;
grant execute on function public._velo_has_legacy_balance_trigger(text) to authenticated, service_role;

-- ============================================================================
-- 7. Apple Shortcut RPCs - Strictly service_role Only (006, 007, 010)
-- ============================================================================

drop function if exists public.shortcut_get_meta(text);
drop function if exists public.shortcut_quick_log(text, numeric, text, text, text, text);

do $$
declare
  v_sig text;
begin
  for v_sig in
    select oid::regprocedure::text
      from pg_proc
     where pronamespace = 'public'::regnamespace
       and proname in ('shortcut_get_meta', 'shortcut_quick_log')
  loop
    execute format('drop function if exists %s', v_sig);
  end loop;
end $$;

create or replace function public.shortcut_get_meta(p_token text)
returns json
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_user_id uuid;
  v_currency text;
  v_wallets json;
  v_categories json;
  v_expense_categories json;
  v_income_categories json;
begin
  if nullif(trim(coalesce(p_token, '')), '') is null then
    return json_build_object('error', 'Invalid Shortcut Token');
  end if;

  select user_id, currency
    into v_user_id, v_currency
    from public.user_settings
   where shortcut_token = trim(p_token)
   limit 1;

  if v_user_id is null then
    return json_build_object('error', 'Invalid Shortcut Token');
  end if;

  select coalesce(json_agg(name order by created_at asc, id asc), '[]'::json)
    into v_wallets
    from public.wallets
   where user_id = v_user_id;

  select coalesce(json_agg(name order by created_at asc, id asc), '[]'::json)
    into v_categories
    from public.categories
   where user_id = v_user_id;

  select coalesce(json_agg(name order by created_at asc, id asc), '[]'::json)
    into v_expense_categories
    from public.categories
   where user_id = v_user_id
     and type = 'expense';

  select coalesce(json_agg(name order by created_at asc, id asc), '[]'::json)
    into v_income_categories
    from public.categories
   where user_id = v_user_id
     and type = 'income';

  return json_build_object(
    'currency', v_currency,
    'wallets', v_wallets,
    'categories', v_categories,
    'expense_categories', v_expense_categories,
    'income_categories', v_income_categories
  );
end;
$function$;

create or replace function public.shortcut_quick_log(
  p_token text,
  p_amount numeric,
  p_wallet_name text,
  p_category_name text,
  p_type text default 'expense',
  p_note text default ''
)
returns json
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_user_id uuid;
  v_settings_currency text;
  v_wallet_id uuid;
  v_wallet_name text;
  v_wallet_currency text;
  v_category_id uuid;
  v_category_name text;
  v_type text := lower(trim(coalesce(p_type, 'expense')));
  v_amount numeric := round(coalesce(p_amount, 0)::numeric, 3);
  v_new_balance numeric;
begin
  if nullif(trim(coalesce(p_token, '')), '') is null then
    return json_build_object('error', 'Invalid Shortcut Token');
  end if;

  select user_id, currency
    into v_user_id, v_settings_currency
    from public.user_settings
   where shortcut_token = trim(p_token)
   limit 1;

  if v_user_id is null then
    return json_build_object('error', 'Invalid Shortcut Token');
  end if;

  if v_type not in ('expense', 'income') then
    return json_build_object('error', 'Invalid transaction type');
  end if;

  if v_amount is null or v_amount <= 0 then
    return json_build_object('error', 'Amount must be greater than 0');
  end if;

  select id, name, currency
    into v_wallet_id, v_wallet_name, v_wallet_currency
    from public.wallets
   where user_id = v_user_id
     and lower(trim(name)) = lower(trim(coalesce(p_wallet_name, '')))
   order by created_at asc, id asc
   limit 1;

  if v_wallet_id is null then
    select id, name, currency
      into v_wallet_id, v_wallet_name, v_wallet_currency
      from public.wallets
     where user_id = v_user_id
     order by created_at asc, id asc
     limit 1;
  end if;

  if v_wallet_id is null then
    return json_build_object('error', 'No wallet found for user');
  end if;

  if nullif(trim(coalesce(p_category_name, '')), '') is not null then
    select id, name
      into v_category_id, v_category_name
      from public.categories
     where user_id = v_user_id
       and lower(trim(name)) = lower(trim(p_category_name))
     order by case when type = v_type then 0 else 1 end asc, created_at asc, id asc
     limit 1;
  end if;

  perform 1
     from public.wallets
    where id = v_wallet_id
      and user_id = v_user_id
      for update;

  insert into public.transactions (
    user_id,
    wallet_id,
    category_id,
    type,
    amount,
    note,
    source
  )
  values (
    v_user_id,
    v_wallet_id,
    v_category_id,
    v_type,
    v_amount,
    coalesce(p_note, ''),
    'shortcut'
  );

  if not public._velo_has_legacy_balance_trigger('INSERT') then
    update public.wallets
       set balance = round((coalesce(balance, 0) + case when v_type = 'income' then v_amount else -v_amount end)::numeric, 3)
     where id = v_wallet_id
       and user_id = v_user_id
    returning balance into v_new_balance;
  else
    select balance
      into v_new_balance
      from public.wallets
     where id = v_wallet_id
       and user_id = v_user_id;
  end if;

  return json_build_object(
    'amount', v_amount,
    'wallet_name', v_wallet_name,
    'category_name', coalesce(v_category_name, ''),
    'type', v_type,
    'currency', coalesce(nullif(v_wallet_currency, ''), nullif(v_settings_currency, ''), '₹'),
    'wallet_currency', v_wallet_currency,
    'new_balance', v_new_balance
  );
end;
$$;

do $$
declare
  v_sig text;
begin
  for v_sig in
    select oid::regprocedure::text
      from pg_proc
     where pronamespace = 'public'::regnamespace
       and proname in ('shortcut_get_meta', 'shortcut_quick_log')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_sig);
    execute format('grant execute on function %s to service_role', v_sig);
  end loop;
end $$;

-- ============================================================================
-- 8. Hardened Atomic Ledger RPCs & O(1) Sync Digest (002, 007, 008, 010)
-- ============================================================================

drop function if exists public.ledger_adjust_wallet_balance(uuid, numeric);
create or replace function public.ledger_adjust_wallet_balance(
  p_wallet_id uuid,
  p_delta numeric
)
returns numeric
language plpgsql
security invoker
as $$
declare
  v_new_balance numeric;
begin
  update public.wallets
     set balance = round((coalesce(balance, 0) + coalesce(p_delta, 0))::numeric, 3)
   where id = p_wallet_id
     and user_id = auth.uid()
  returning balance into v_new_balance;

  if not found then
    raise exception 'Wallet not found or access denied';
  end if;

  return v_new_balance;
end;
$$;

drop function if exists public.ledger_commit_transaction(jsonb);
create or replace function public.ledger_commit_transaction(
  p_tx jsonb
)
returns public.transactions
language plpgsql
security invoker
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid := nullif(p_tx->>'id', '')::uuid;
  v_wallet_id uuid := nullif(p_tx->>'wallet_id', '')::uuid;
  v_to_wallet_id uuid := nullif(p_tx->>'to_wallet_id', '')::uuid;
  v_category_id uuid := nullif(p_tx->>'category_id', '')::uuid;
  v_split_parent_id uuid := nullif(p_tx->>'split_parent_id', '')::uuid;
  v_type text := p_tx->>'type';
  v_amount numeric := nullif(p_tx->>'amount', '')::numeric;
  v_to_amount numeric := nullif(p_tx->>'to_amount', '')::numeric;
  v_my_share numeric := nullif(p_tx->>'my_share', '')::numeric;
  v_existing public.transactions;
  v_inserted public.transactions;
  v_has_legacy_trigger boolean := false;
  v_recv_amount numeric;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  if v_id is null then
    raise exception 'Transaction id is required';
  end if;

  if v_wallet_id is null then
    raise exception 'Wallet id is required';
  end if;

  if v_type is null or v_type not in ('expense', 'income', 'transfer') then
    raise exception 'Invalid transaction type: %', coalesce(v_type, '<null>');
  end if;

  if v_type = 'transfer' and (v_to_wallet_id is null or v_to_wallet_id = v_wallet_id) then
    raise exception 'Transfer requires two distinct wallets';
  end if;

  if v_amount is not null then
    v_amount := round(v_amount, 3);
  end if;

  if v_amount is null or v_amount <= 0 then
    raise exception 'Transaction amount must be greater than 0';
  end if;

  v_to_amount := case when v_to_amount is not null then round(v_to_amount, 3) else null end;

  if v_to_amount is not null and v_to_amount <= 0 then
    raise exception 'Transfer destination amount must be greater than 0';
  end if;

  if v_my_share is not null and (v_my_share < 0 or v_my_share > v_amount) then
    raise exception 'Invalid my_share value';
  end if;

  select * into v_existing
    from public.transactions
   where id = v_id
     and user_id = v_uid;

  if found then
    return v_existing;
  end if;

  if not exists (
    select 1
      from public.wallets
     where id = v_wallet_id
       and user_id = v_uid
  ) then
    raise exception 'Wallet not found or access denied';
  end if;

  if v_to_wallet_id is not null and not exists (
    select 1
      from public.wallets
     where id = v_to_wallet_id
       and user_id = v_uid
  ) then
    raise exception 'Destination wallet not found or access denied';
  end if;

  if v_category_id is not null and not exists (
    select 1
      from public.categories
     where id = v_category_id
       and user_id = v_uid
  ) then
    raise exception 'Category not found or access denied';
  end if;

  if v_split_parent_id is not null and not exists (
    select 1
      from public.transactions
     where id = v_split_parent_id
       and user_id = v_uid
  ) then
    raise exception 'Split parent transaction not found or access denied';
  end if;

  -- Lock affected wallet rows in deterministic ID order to prevent multi-wallet deadlocks.
  perform 1
     from public.wallets
    where id in (v_wallet_id, v_to_wallet_id)
      and user_id = v_uid
    order by id
      for update;

  insert into public.transactions (
    id,
    user_id,
    wallet_id,
    to_wallet_id,
    category_id,
    type,
    amount,
    to_amount,
    my_share,
    split_parent_id,
    note,
    source,
    created_at
  )
  values (
    v_id,
    v_uid,
    v_wallet_id,
    v_to_wallet_id,
    v_category_id,
    v_type,
    v_amount,
    v_to_amount,
    v_my_share,
    v_split_parent_id,
    coalesce(p_tx->>'note', ''),
    coalesce(nullif(p_tx->>'source', ''), 'app'),
    coalesce(nullif(p_tx->>'created_at', '')::timestamptz, now())
  )
  on conflict (id) do nothing
  returning * into v_inserted;

  if not found then
    select * into v_existing
      from public.transactions
     where id = v_id
       and user_id = v_uid;
    if not found then
      raise exception 'Transaction ID conflict';
    end if;
    return v_existing;
  end if;

  v_has_legacy_trigger := public._velo_has_legacy_balance_trigger('INSERT');

  if not v_has_legacy_trigger then
    v_recv_amount := public._velo_transfer_receive_amount(v_inserted.amount, v_inserted.to_amount, v_inserted.note);

    with deltas as (
      select wid, round(sum(delta)::numeric, 3) as net_delta
      from (
        select v_inserted.wallet_id as wid,
               case when v_inserted.type = 'income' then coalesce(v_inserted.amount, 0)
                    else -coalesce(v_inserted.amount, 0) end as delta
        where v_inserted.wallet_id is not null
        union all
        select v_inserted.to_wallet_id as wid,
               v_recv_amount as delta
        where v_inserted.type = 'transfer'
          and v_inserted.to_wallet_id is not null
      ) legs
      group by wid
      having round(sum(delta)::numeric, 3) <> 0
    )
    update public.wallets w
       set balance = round((coalesce(w.balance, 0) + d.net_delta)::numeric, 3)
      from deltas d
     where w.id = d.wid
       and w.user_id = v_uid;
  end if;

  insert into public.user_sync_state (user_id, revision, updated_at)
  values (v_uid, 1, clock_timestamp())
  on conflict (user_id) do update
    set revision = public.user_sync_state.revision + 1,
        updated_at = clock_timestamp();

  return v_inserted;
end;
$$;

drop function if exists public.ledger_update_transaction(uuid, jsonb);
create or replace function public.ledger_update_transaction(
  p_id uuid,
  p_fields jsonb
)
returns public.transactions
language plpgsql
security invoker
as $$
declare
  v_uid uuid := auth.uid();
  v_old public.transactions;
  v_new public.transactions;
  v_next_type text;
  v_next_amount numeric;
  v_next_wallet_id uuid;
  v_next_to_wallet_id uuid;
  v_next_to_amount numeric;
  v_next_category_id uuid;
  v_next_split_parent_id uuid;
  v_next_my_share numeric;
  v_has_legacy_trigger boolean := false;
  v_old_recv numeric;
  v_new_recv numeric;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  select * into v_old
    from public.transactions
   where id = p_id
     and user_id = v_uid
   for update;

  if not found then
    return null;
  end if;

  v_next_type := case when p_fields ? 'type' then p_fields->>'type' else v_old.type end;
  v_next_amount := case when p_fields ? 'amount' then nullif(p_fields->>'amount', '')::numeric else v_old.amount end;
  v_next_wallet_id := case when p_fields ? 'wallet_id' then nullif(p_fields->>'wallet_id', '')::uuid else v_old.wallet_id end;
  v_next_to_wallet_id := case when p_fields ? 'to_wallet_id' then nullif(p_fields->>'to_wallet_id', '')::uuid else v_old.to_wallet_id end;
  v_next_to_amount := case when p_fields ? 'to_amount' then nullif(p_fields->>'to_amount', '')::numeric else v_old.to_amount end;
  v_next_category_id := case when p_fields ? 'category_id' then nullif(p_fields->>'category_id', '')::uuid else v_old.category_id end;
  v_next_split_parent_id := case when p_fields ? 'split_parent_id' then nullif(p_fields->>'split_parent_id', '')::uuid else v_old.split_parent_id end;
  v_next_my_share := case when p_fields ? 'my_share' then nullif(p_fields->>'my_share', '')::numeric else v_old.my_share end;

  if v_next_type is null or v_next_type not in ('expense', 'income', 'transfer') then
    raise exception 'Invalid transaction type: %', coalesce(v_next_type, '<null>');
  end if;

  if v_next_amount is not null then
    v_next_amount := round(v_next_amount, 3);
  end if;

  if v_next_amount is null or v_next_amount <= 0 then
    raise exception 'Transaction amount must be greater than 0';
  end if;

  if v_next_wallet_id is null then
    raise exception 'Wallet id is required';
  end if;

  if v_next_type = 'transfer' and (v_next_to_wallet_id is null or v_next_to_wallet_id = v_next_wallet_id) then
    raise exception 'Transfer requires two distinct wallets';
  end if;

  v_next_to_amount := case when v_next_to_amount is not null then round(v_next_to_amount, 3) else null end;

  if v_next_to_amount is not null and v_next_to_amount <= 0 then
    raise exception 'Transfer destination amount must be greater than 0';
  end if;

  if v_next_my_share is not null and (v_next_my_share < 0 or v_next_my_share > v_next_amount) then
    raise exception 'Invalid my_share value';
  end if;

  if not exists (
    select 1
      from public.wallets
     where id = v_next_wallet_id
       and user_id = v_uid
  ) then
    raise exception 'Wallet not found or access denied';
  end if;

  if v_next_to_wallet_id is not null and not exists (
    select 1
      from public.wallets
     where id = v_next_to_wallet_id
       and user_id = v_uid
  ) then
    raise exception 'Destination wallet not found or access denied';
  end if;

  if v_next_category_id is not null and not exists (
    select 1
      from public.categories
     where id = v_next_category_id
       and user_id = v_uid
  ) then
    raise exception 'Category not found or access denied';
  end if;

  if v_next_split_parent_id is not null then
    if v_next_split_parent_id = p_id or not exists (
      select 1
        from public.transactions
       where id = v_next_split_parent_id
         and user_id = v_uid
    ) then
      raise exception 'Split parent transaction not found or access denied';
    end if;
  end if;

  -- Lock all old & new affected wallets in deterministic ID order before computing/applying deltas.
  perform 1
     from public.wallets
    where id in (v_old.wallet_id, v_old.to_wallet_id, v_next_wallet_id, v_next_to_wallet_id)
      and user_id = v_uid
    order by id
      for update;

  update public.transactions
     set type = v_next_type,
         amount = v_next_amount,
         note = case when p_fields ? 'note' then coalesce(p_fields->>'note', '') else v_old.note end,
         wallet_id = v_next_wallet_id,
         to_wallet_id = v_next_to_wallet_id,
         to_amount = v_next_to_amount,
         category_id = v_next_category_id,
         my_share = v_next_my_share,
         split_parent_id = v_next_split_parent_id,
         created_at = case when p_fields ? 'created_at' then coalesce(nullif(p_fields->>'created_at', '')::timestamptz, v_old.created_at) else v_old.created_at end
   where id = p_id
     and user_id = v_uid
  returning * into v_new;

  v_has_legacy_trigger := public._velo_has_legacy_balance_trigger('UPDATE');

  if not v_has_legacy_trigger then
    v_old_recv := public._velo_transfer_receive_amount(v_old.amount, v_old.to_amount, v_old.note);
    v_new_recv := public._velo_transfer_receive_amount(v_new.amount, v_new.to_amount, v_new.note);

    with deltas as (
      select wid, round(sum(delta)::numeric, 3) as net_delta
      from (
        select v_old.wallet_id as wid,
               case when v_old.type = 'income' then -coalesce(v_old.amount, 0)
                    else coalesce(v_old.amount, 0) end as delta
        where v_old.wallet_id is not null
        union all
        select v_old.to_wallet_id as wid,
               -v_old_recv as delta
        where v_old.type = 'transfer'
          and v_old.to_wallet_id is not null
        union all
        select v_new.wallet_id as wid,
               case when v_new.type = 'income' then coalesce(v_new.amount, 0)
                    else -coalesce(v_new.amount, 0) end as delta
        where v_new.wallet_id is not null
        union all
        select v_new.to_wallet_id as wid,
               v_new_recv as delta
        where v_new.type = 'transfer'
          and v_new.to_wallet_id is not null
      ) legs
      group by wid
      having round(sum(delta)::numeric, 3) <> 0
    )
    update public.wallets w
       set balance = round((coalesce(w.balance, 0) + d.net_delta)::numeric, 3)
      from deltas d
     where w.id = d.wid
       and w.user_id = v_uid;
  end if;

  insert into public.user_sync_state (user_id, revision, updated_at)
  values (v_uid, 1, clock_timestamp())
  on conflict (user_id) do update
    set revision = public.user_sync_state.revision + 1,
        updated_at = clock_timestamp();

  return v_new;
end;
$$;

drop function if exists public.ledger_delete_transaction(uuid);
create or replace function public.ledger_delete_transaction(
  p_id uuid
)
returns jsonb
language plpgsql
security invoker
as $$
declare
  v_uid uuid := auth.uid();
  v_old public.transactions;
  v_has_legacy_trigger boolean := false;
  v_old_recv numeric;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  select * into v_old
    from public.transactions
   where id = p_id
     and user_id = v_uid
   for update;

  if not found then
    return jsonb_build_object('deleted', false, 'already_deleted', true);
  end if;

  -- Lock affected wallets in deterministic ID order before deleting and reversing balances.
  perform 1
     from public.wallets
    where id in (v_old.wallet_id, v_old.to_wallet_id)
      and user_id = v_uid
    order by id
      for update;

  delete from public.transactions
   where id = p_id
     and user_id = v_uid;

  v_has_legacy_trigger := public._velo_has_legacy_balance_trigger('DELETE');

  if not v_has_legacy_trigger then
    v_old_recv := public._velo_transfer_receive_amount(v_old.amount, v_old.to_amount, v_old.note);

    with deltas as (
      select wid, round(sum(delta)::numeric, 3) as net_delta
      from (
        select v_old.wallet_id as wid,
               case when v_old.type = 'income' then -coalesce(v_old.amount, 0)
                    else coalesce(v_old.amount, 0) end as delta
        where v_old.wallet_id is not null
        union all
        select v_old.to_wallet_id as wid,
               -v_old_recv as delta
        where v_old.type = 'transfer'
          and v_old.to_wallet_id is not null
      ) legs
      group by wid
      having round(sum(delta)::numeric, 3) <> 0
    )
    update public.wallets w
       set balance = round((coalesce(w.balance, 0) + d.net_delta)::numeric, 3)
      from deltas d
     where w.id = d.wid
       and w.user_id = v_uid;
  end if;

  insert into public.user_sync_state (user_id, revision, updated_at)
  values (v_uid, 1, clock_timestamp())
  on conflict (user_id) do update
    set revision = public.user_sync_state.revision + 1,
        updated_at = clock_timestamp();

  return jsonb_build_object('deleted', true);
end;
$$;

drop function if exists public.ledger_batch_update_my_share(jsonb);
create or replace function public.ledger_batch_update_my_share(
  p_updates jsonb
)
returns integer
language plpgsql
security invoker
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  update public.transactions t
     set my_share = u.my_share
    from jsonb_to_recordset(coalesce(p_updates, '[]'::jsonb)) as u(id uuid, my_share numeric)
   where t.id = u.id
     and t.user_id = v_uid;

  get diagnostics v_count = row_count;

  if v_count > 0 then
    insert into public.user_sync_state (user_id, revision, updated_at)
    values (v_uid, 1, clock_timestamp())
    on conflict (user_id) do update
      set revision = public.user_sync_state.revision + 1,
          updated_at = clock_timestamp();
  end if;

  return v_count;
end;
$$;

drop function if exists public.get_workspace_sync_digest();
create or replace function public.get_workspace_sync_digest()
returns jsonb
language sql
security invoker
stable
as $$
  select coalesce(
    (
      select jsonb_build_object(
        'revision', revision,
        'updated_at', updated_at
      )
      from public.user_sync_state
      where user_id = auth.uid()
    ),
    jsonb_build_object('revision', 0, 'updated_at', null)
  );
$$;

revoke execute on function public.ledger_adjust_wallet_balance(uuid, numeric) from public, anon;
grant execute on function public.ledger_adjust_wallet_balance(uuid, numeric) to authenticated, service_role;

revoke execute on function public.get_workspace_sync_digest() from public, anon;
grant execute on function public.get_workspace_sync_digest() to authenticated, service_role;

revoke execute on function public.ledger_commit_transaction(jsonb) from public, anon;
grant execute on function public.ledger_commit_transaction(jsonb) to authenticated, service_role;

revoke execute on function public.ledger_update_transaction(uuid, jsonb) from public, anon;
grant execute on function public.ledger_update_transaction(uuid, jsonb) to authenticated, service_role;

revoke execute on function public.ledger_delete_transaction(uuid) from public, anon;
grant execute on function public.ledger_delete_transaction(uuid) to authenticated, service_role;

revoke execute on function public.ledger_batch_update_my_share(jsonb) from public, anon;
grant execute on function public.ledger_batch_update_my_share(jsonb) to authenticated, service_role;

-- ============================================================================
-- 11. Daily Expense Reminder Push Notifications (011)
-- ============================================================================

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
