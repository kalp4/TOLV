-- Prefer matching category type (expense/income) when multiple categories share a name (e.g. "Other").
-- Safe and idempotent to run on existing databases after migration 010.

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
       and proname = 'shortcut_quick_log'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_sig);
    execute format('grant execute on function %s to service_role', v_sig);
  end loop;
end $$;
