-- Tolv Ledger & Shortcut Hardening Migration (Idempotent)
-- 1. Tightens legacy balance trigger detection by DML event (INSERT/UPDATE/DELETE) and UPDATE wallets pattern.
-- 2. Prevents shortcut_quick_log from double-applying wallet balances when a legacy INSERT trigger exists.
-- 3. Hardens ledger_commit_transaction, ledger_update_transaction, and ledger_delete_transaction
--    with 3-decimal rounding, transfer validation, foreign-key ownership checks, and empty created_at guards.

-- 1. Event-scoped legacy balance trigger detection (0-arg calls stay compatible via DEFAULT null)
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

-- 2. Legacy-trigger-safe shortcut_quick_log
-- Drop existing signature(s) first to avoid PostgreSQL 42P13 when existing functions carry legacy parameter defaults.
drop function if exists public.shortcut_quick_log(text, numeric, text, text, text, text);

do $$
declare
  v_sig text;
begin
  for v_sig in
    select oid::regprocedure::text
      from pg_proc
     where pronamespace = 'public'::regnamespace
       and proname = 'shortcut_quick_log'
  loop
    execute format('drop function if exists %s', v_sig);
  end loop;
end $$;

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
       and proname = 'shortcut_quick_log'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_sig);
    execute format('grant execute on function %s to service_role', v_sig);
  end loop;
end $$;

-- 3. Hardened Atomic Ledger RPCs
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

revoke execute on function public.ledger_commit_transaction(jsonb) from public, anon;
grant execute on function public.ledger_commit_transaction(jsonb) to authenticated, service_role;

revoke execute on function public.ledger_update_transaction(uuid, jsonb) from public, anon;
grant execute on function public.ledger_update_transaction(uuid, jsonb) to authenticated, service_role;

revoke execute on function public.ledger_delete_transaction(uuid) from public, anon;
grant execute on function public.ledger_delete_transaction(uuid) to authenticated, service_role;
