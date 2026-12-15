-- Optional Tolv Fast Background Sync & Single-RTT Atomic Ledger RPCs
-- Run this in your Supabase SQL Editor to combine transaction mutations + wallet balance updates
-- into single round-trips and enable tiny ~200-byte change-digest checks on focus/resume.
-- Safe to re-run (idempotent) and compatible with schemas both with and without balance triggers.

alter table public.transactions
  add column if not exists my_share numeric,
  add column if not exists split_parent_id uuid references public.transactions(id) on delete set null,
  add column if not exists to_amount numeric;

alter table public.wallets
  add column if not exists currency text;

alter table public.user_settings
  add column if not exists theme_prefs jsonb;

create index if not exists idx_transactions_user_created
  on public.transactions (user_id, created_at desc);

create index if not exists idx_wallets_user_created
  on public.wallets (user_id, created_at asc);

create index if not exists idx_categories_user_created
  on public.categories (user_id, created_at asc);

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

create or replace function public.ledger_commit_transaction(
  p_tx jsonb
)
returns public.transactions
language plpgsql
security invoker
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid := (p_tx->>'id')::uuid;
  v_existing public.transactions;
  v_inserted public.transactions;
  v_has_triggers boolean := false;
  v_recv_amount numeric;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  select * into v_existing
    from public.transactions
   where id = v_id
     and user_id = v_uid;

  if found then
    return v_existing;
  end if;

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
    (p_tx->>'wallet_id')::uuid,
    nullif(p_tx->>'to_wallet_id', '')::uuid,
    nullif(p_tx->>'category_id', '')::uuid,
    p_tx->>'type',
    (p_tx->>'amount')::numeric,
    nullif(p_tx->>'to_amount', '')::numeric,
    nullif(p_tx->>'my_share', '')::numeric,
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

  select exists (
    select 1
      from pg_trigger
     where tgrelid = 'public.transactions'::regclass
       and not tgisinternal
       and tgenabled <> 'D'
  ) into v_has_triggers;

  if not v_has_triggers then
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
  v_has_triggers boolean := false;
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

  update public.transactions
     set amount = case when p_fields ? 'amount' then (p_fields->>'amount')::numeric else v_old.amount end,
         note = case when p_fields ? 'note' then coalesce(p_fields->>'note', '') else v_old.note end,
         wallet_id = case when p_fields ? 'wallet_id' then (p_fields->>'wallet_id')::uuid else v_old.wallet_id end,
         to_wallet_id = case when p_fields ? 'to_wallet_id' then nullif(p_fields->>'to_wallet_id', '')::uuid else v_old.to_wallet_id end,
         to_amount = case when p_fields ? 'to_amount' then nullif(p_fields->>'to_amount', '')::numeric else v_old.to_amount end,
         category_id = case when p_fields ? 'category_id' then nullif(p_fields->>'category_id', '')::uuid else v_old.category_id end,
         my_share = case when p_fields ? 'my_share' then nullif(p_fields->>'my_share', '')::numeric else v_old.my_share end,
         split_parent_id = case when p_fields ? 'split_parent_id' then nullif(p_fields->>'split_parent_id', '')::uuid else v_old.split_parent_id end,
         created_at = case when p_fields ? 'created_at' then (p_fields->>'created_at')::timestamptz else v_old.created_at end
   where id = p_id
     and user_id = v_uid
  returning * into v_new;

  select exists (
    select 1
      from pg_trigger
     where tgrelid = 'public.transactions'::regclass
       and not tgisinternal
       and tgenabled <> 'D'
  ) into v_has_triggers;

  if not v_has_triggers then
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
  v_has_triggers boolean := false;
  v_old_recv numeric;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  delete from public.transactions
   where id = p_id
     and user_id = v_uid
  returning * into v_old;

  if not found then
    return jsonb_build_object('deleted', false, 'already_deleted', true);
  end if;

  select exists (
    select 1
      from pg_trigger
     where tgrelid = 'public.transactions'::regclass
       and not tgisinternal
       and tgenabled <> 'D'
  ) into v_has_triggers;

  if not v_has_triggers then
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
  return v_count;
end;
$$;

create or replace function public.get_workspace_sync_digest()
returns jsonb
language sql
security invoker
stable
as $$
  select jsonb_build_object(
    'tx_count', (select count(*) from public.transactions where user_id = auth.uid()),
    'tx_hash', (
      select coalesce(sum(hashtext(
        id::text || '|' || coalesce(wallet_id::text, '') || '|' || coalesce(to_wallet_id::text, '') || '|' ||
        coalesce(category_id::text, '') || '|' || coalesce(type, '') || '|' || coalesce(amount::text, '0') || '|' ||
        coalesce(to_amount::text, '') || '|' || coalesce(my_share::text, '') || '|' || coalesce(split_parent_id::text, '') || '|' ||
        coalesce(note, '') || '|' || coalesce(created_at::text, '')
      )::bigint), 0)
      from public.transactions
      where user_id = auth.uid()
    ),
    'wallet_hash', (
      select coalesce(sum(hashtext(
        id::text || '|' || coalesce(name, '') || '|' || coalesce(type, '') || '|' ||
        coalesce(balance::text, '0') || '|' || coalesce(color, '') || '|' || coalesce(icon, '') || '|' ||
        coalesce(currency, '')
      )::bigint), 0)
      from public.wallets
      where user_id = auth.uid()
    ),
    'category_hash', (
      select coalesce(sum(hashtext(
        id::text || '|' || coalesce(name, '') || '|' || coalesce(type, '') || '|' ||
        coalesce(icon, '') || '|' || coalesce(color, '') || '|' || coalesce(monthly_budget::text, '')
      )::bigint), 0)
      from public.categories
      where user_id = auth.uid()
    ),
    'settings_hash', coalesce((
      select coalesce(hashtext(
        coalesce(currency, '') || '|' || coalesce(shortcut_token, '') || '|' || coalesce(theme_prefs::text, '')
      ), 0)
      from public.user_settings
      where user_id = auth.uid()
    ), 0)
  );
$$;
