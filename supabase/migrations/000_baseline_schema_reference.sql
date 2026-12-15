-- Tolv Baseline Schema Reference / Bootstrap Migration (Idempotent)
-- Purpose: Reproducible schema, RLS, and baseline RPC reference for fresh Supabase projects.
-- Safe on existing databases: tables/policies use IF NOT EXISTS and existing RPCs are preserved (avoids SQL 42P13 return-type conflicts).
-- Recommended migration run order:
--   Fresh DB:    000 -> 001 -> 002 -> 003 -> 004 -> 005 -> 006 -> 007 -> 008 -> 009
--   Existing DB: 007 -> 008 -> 009 (or 000 -> 009 safely)

create extension if not exists pgcrypto;

-- 1. User Settings
create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  currency text not null default '₹',
  shortcut_token text unique,
  theme_prefs jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Wallets / Accounts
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

-- 3. Categories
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

-- 4. Transactions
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

-- Row-Level Security (RLS)
alter table public.user_settings enable row level security;
alter table public.wallets enable row level security;
alter table public.categories enable row level security;
alter table public.transactions enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'user_settings' and policyname = 'Users manage own settings'
  ) then
    create policy "Users manage own settings"
      on public.user_settings
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;

  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'wallets' and policyname = 'Users manage own wallets'
  ) then
    create policy "Users manage own wallets"
      on public.wallets
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;

  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'categories' and policyname = 'Users manage own categories'
  ) then
    create policy "Users manage own categories"
      on public.categories
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;

  if not exists (
    select 1 from pg_policies where schemaname = 'public' and tablename = 'transactions' and policyname = 'Users manage own transactions'
  ) then
    create policy "Users manage own transactions"
      on public.transactions
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;

grant select, insert, update, delete on table public.user_settings, public.wallets, public.categories, public.transactions to authenticated;
grant all on table public.user_settings, public.wallets, public.categories, public.transactions to service_role;

-- Keep-alive health check RPC for scheduled Vercel Cron (/api/keepalive)
-- Guarded with to_regprocedure so existing databases keeping an older keep_alive_ping() return type never hit SQL 42P13.
do $mig$
declare
  v_sig text;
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

  -- Shortcut metadata & quick-log contracts (invoked server-side by /api/shortcut with service_role)
  if to_regprocedure('public.shortcut_get_meta(text)') is null
     and not exists (
       select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'shortcut_get_meta'
     ) then
    execute $fn$
      create function public.shortcut_get_meta(p_token text)
      returns json
      language plpgsql
      security definer
      set search_path to 'public', 'pg_temp'
      as $body$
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
      $body$;
    $fn$;
  end if;

  if to_regprocedure('public.shortcut_quick_log(text, numeric, text, text, text, text)') is null
     and not exists (
       select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'shortcut_quick_log'
     ) then
    execute $fn$
      create function public.shortcut_quick_log(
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
      as $body$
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
           order by created_at asc, id asc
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

        update public.wallets
           set balance = round((coalesce(balance, 0) + case when v_type = 'income' then v_amount else -v_amount end)::numeric, 3)
         where id = v_wallet_id
           and user_id = v_user_id
        returning balance into v_new_balance;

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
      $body$;
    $fn$;
  end if;

  for v_sig in
    select oid::regprocedure::text
      from pg_proc
     where pronamespace = 'public'::regnamespace
       and proname in ('shortcut_get_meta', 'shortcut_quick_log')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', v_sig);
    execute format('grant execute on function %s to service_role', v_sig);
  end loop;
end $mig$;
