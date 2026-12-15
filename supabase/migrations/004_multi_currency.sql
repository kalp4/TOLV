-- Optional Tolv Multi-Currency Column Migration
-- Per-wallet currencies and cross-currency transfers also work automatically via metadata & note tags before running this SQL.

alter table public.wallets
  add column if not exists currency text;

alter table public.transactions
  add column if not exists to_amount numeric;
