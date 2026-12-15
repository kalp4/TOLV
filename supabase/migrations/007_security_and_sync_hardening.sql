-- Tolv Security & Sync Hardening Migration (Idempotent)
-- 1. Locks down Shortcut RPCs exclusively to service_role and indexes shortcut_token lookups.
-- 2. Replaces fragile wildcard pg_trigger detection with an explicit legacy balance trigger allowlist.
-- 3. Adds deterministic ORDER BY id FOR UPDATE wallet locking to prevent multi-wallet deadlocks.
-- 4. Validates amount > 0 and type IN ('expense', 'income', 'transfer') inside ledger RPCs.
-- 5. Replaces O(N) full-table digest hashing with an O(1) user_sync_state revision table.

-- 0. Ensure required columns exist (safe if earlier optional migrations were skipped)
alter table public.transactions
  add column if not exists my_share numeric,
  add column if not exists split_parent_id uuid references public.transactions(id) on delete set null,
  add column if not exists to_amount numeric;

alter table public.wallets
  add column if not exists currency text;

alter table public.user_settings
  add column if not exists theme_prefs jsonb;

-- 1. Shortcut token index & RPC privilege lockdown
create index if not exists idx_user_settings_shortcut_token
  on public.user_settings (shortcut_token)
  where shortcut_token is not null;

do $$
declare
  v_sig text;
begin
  if to_regprocedure('public.shortcut_get_meta(text)') is not null then
    execute 'revoke execute on function public.shortcut_get_meta(text) from public, anon, authenticated';
    execute 'grant execute on function public.shortcut_get_meta(text) to service_role';
  end if;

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

-- 2. O(1) Sync Revision Table + RLS + Lightweight Triggers
create table if not exists public.user_sync_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.user_sync_state enable row level security;

do $$
begin
  if not exists (
    select 1
      from pg_policies
     where schemaname = 'public'
       and tablename = 'user_sync_state'
       and policyname = 'Users manage own sync state'
  ) then
    create policy "Users manage own sync state"
      on public.user_sync_state
      for all
      using (auth.uid() = user_id)
      with check (auth.uid() = user_id);
  end if;
end $$;

revoke all on table public.user_sync_state from public, anon;
grant select, insert, update on table public.user_sync_state to authenticated;
grant all on table public.user_sync_state to service_role;

insert into public.user_sync_state (user_id, revision, updated_at)
select id, 1, now()
  from auth.users
on conflict (user_id) do nothing;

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

-- 3. Explicit legacy balance trigger check & transfer helper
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

-- Unrelated audit/updated_at/sync triggers never skip balance updates, while any trigger
-- on public.transactions that actually references wallets is detected reliably regardless of name.
create or replace function public._velo_has_legacy_balance_trigger()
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
         t.tgname in (
           'trg_update_wallet_balance',
           'update_wallet_balance',
           'sync_wallet_balance',
           'transactions_balance_trigger',
           'wallet_balance_trigger',
           'on_transaction_balance_change'
         )
         or p.prosrc ~* '\mwallets\M'
       )
  );
$$;

-- 4. Hardened Atomic Ledger RPCs with input validation, deterministic wallet locking, and O(1) sync bump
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

  if v_amount is null or v_amount <= 0 then
    raise exception 'Transaction amount must be greater than 0';
  end if;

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
    nullif(p_tx->>'category_id', '')::uuid,
    v_type,
    v_amount,
    v_to_amount,
    v_my_share,
    nullif(p_tx->>'split_parent_id', '')::uuid,
    coalesce(p_tx->>'note', ''),
    coalesce(nullif(p_tx->>'source', ''), 'app'),
    coalesce((p_tx->>'created_at')::timestamptz, now())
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

  v_has_legacy_trigger := public._velo_has_legacy_balance_trigger();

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
  v_next_my_share := case when p_fields ? 'my_share' then nullif(p_fields->>'my_share', '')::numeric else v_old.my_share end;

  if v_next_type is null or v_next_type not in ('expense', 'income', 'transfer') then
    raise exception 'Invalid transaction type: %', coalesce(v_next_type, '<null>');
  end if;

  if v_next_amount is null or v_next_amount <= 0 then
    raise exception 'Transaction amount must be greater than 0';
  end if;

  if v_next_wallet_id is null then
    raise exception 'Wallet id is required';
  end if;

  if v_next_to_amount is not null and v_next_to_amount <= 0 then
    raise exception 'Transfer destination amount must be greater than 0';
  end if;

  if v_next_my_share is not null and (v_next_my_share < 0 or v_next_my_share > v_next_amount) then
    raise exception 'Invalid my_share value';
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
         category_id = case when p_fields ? 'category_id' then nullif(p_fields->>'category_id', '')::uuid else v_old.category_id end,
         my_share = v_next_my_share,
         split_parent_id = case when p_fields ? 'split_parent_id' then nullif(p_fields->>'split_parent_id', '')::uuid else v_old.split_parent_id end,
         created_at = case when p_fields ? 'created_at' then (p_fields->>'created_at')::timestamptz else v_old.created_at end
   where id = p_id
     and user_id = v_uid
  returning * into v_new;

  v_has_legacy_trigger := public._velo_has_legacy_balance_trigger();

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

  v_has_legacy_trigger := public._velo_has_legacy_balance_trigger();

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

-- 5. O(1) Workspace Sync Digest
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
