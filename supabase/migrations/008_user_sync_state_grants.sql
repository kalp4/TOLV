-- Tolv Hotfix Migration: Ensure SQL privileges exist for user_sync_state and O(1) sync / ledger RPCs
-- Safe to run multiple times (idempotent). Fixes SQL 42501 "permission denied for table user_sync_state".

alter table public.user_sync_state enable row level security;

revoke all on table public.user_sync_state from public, anon;
grant select, insert, update on table public.user_sync_state to authenticated;
grant all on table public.user_sync_state to service_role;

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
