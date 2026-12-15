-- Tolv Split & Reimbursable Expenses Migration (Option A)
-- Run this in your Supabase SQL Editor before logging split or settlement transactions.

alter table public.transactions
  add column if not exists my_share numeric,
  add column if not exists split_parent_id uuid references public.transactions(id) on delete set null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'transactions_my_share_non_negative'
  ) then
    alter table public.transactions
      add constraint transactions_my_share_non_negative
      check (my_share is null or (my_share >= 0 and my_share <= amount));
  end if;
end $$;

create index if not exists idx_transactions_split_parent_id
  on public.transactions(split_parent_id)
  where split_parent_id is not null;
