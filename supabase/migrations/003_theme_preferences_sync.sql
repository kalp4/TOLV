-- Optional Tolv Cloud Theme Preferences Column Migration
-- Theme preferences also sync automatically via Supabase Auth user_metadata even before running this SQL.

alter table public.user_settings
  add column if not exists theme_prefs jsonb;
