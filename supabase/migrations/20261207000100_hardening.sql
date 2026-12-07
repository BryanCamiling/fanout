-- Fanout: tighten function privileges and add database-held instance secrets.

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------
-- Postgres grants EXECUTE on new functions to PUBLIC, which made the RLS
-- helpers callable through the API without signing in. Signed-in users still
-- need them (the policies call them as the querying user); nobody else does.
revoke execute on function public.is_member(uuid) from public, anon;
revoke execute on function public.has_role(uuid, public.member_role[]) from public, anon;
revoke execute on function public.shares_workspace(uuid) from public, anon;
revoke execute on function public.path_workspace(text) from public, anon;
grant execute on function public.is_member(uuid) to authenticated, service_role;
grant execute on function public.has_role(uuid, public.member_role[]) to authenticated, service_role;
grant execute on function public.shares_workspace(uuid) to authenticated, service_role;
grant execute on function public.path_workspace(text) to authenticated, service_role;

-- Trigger functions are never called directly. Triggers keep firing: Postgres
-- checks EXECUTE on a trigger function when the trigger is created, not when it runs.
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Instance secrets
-- ---------------------------------------------------------------------------
-- Values the database and the app both need, readable by the service role
-- only. The first use is the scheduler: a pg_cron job reads "cron_secret" and
-- sends it to the app, and the app checks it against this same row, so the
-- secret never has to be copied into the app's environment by hand.
create table public.instance_secrets (
  key text primary key,
  value text not null,
  created_at timestamptz not null default now()
);

alter table public.instance_secrets enable row level security;
-- No policies on purpose.
revoke all on public.instance_secrets from anon, authenticated;
grant all on public.instance_secrets to service_role;
