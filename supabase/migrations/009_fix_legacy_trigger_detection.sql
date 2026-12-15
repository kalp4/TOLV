-- Tolv Hotfix Migration: Detect any legacy wallet-balance trigger on public.transactions regardless of trigger name
-- Prevents double wallet balance updates when ledger_commit_transaction / ledger_update_transaction /
-- ledger_delete_transaction run alongside a pre-existing balance trigger not in the 6-name list from 007.
-- Safe to re-run (idempotent).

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
