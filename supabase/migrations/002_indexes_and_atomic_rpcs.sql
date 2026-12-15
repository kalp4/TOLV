-- Tolv Performance Indexes & Atomic Ledger RPC Migration
-- Apply in Supabase SQL Editor to optimize multi-user query scaling and guarantee atomic wallet balances.

create index if not exists idx_transactions_user_created
  on public.transactions (user_id, created_at desc);

create index if not exists idx_wallets_user_created
  on public.wallets (user_id, created_at asc);

create index if not exists idx_categories_user_created
  on public.categories (user_id, created_at asc);

-- Atomic wallet balance adjustment RPC (locks rows via SQL UPDATE instead of client CAS).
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