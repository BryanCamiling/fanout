-- Fanout: initial schema
-- Tenancy is workspace-based. Every row that belongs to a workspace carries
-- workspace_id, and row level security checks membership through is_member().
-- OAuth tokens live in channel_secrets, which has RLS on and no policies, so
-- only the service role (server side) can ever read them.

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------
create type public.member_role as enum ('owner', 'admin', 'editor', 'viewer');
create type public.provider as enum ('facebook', 'instagram', 'linkedin', 'x', 'tiktok', 'youtube');
create type public.channel_status as enum ('active', 'needs_reauth', 'disabled');
create type public.post_status as enum ('draft', 'scheduled', 'publishing', 'published', 'partial', 'failed');
create type public.target_status as enum ('pending', 'publishing', 'published', 'failed', 'cancelled');

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text,
  is_instance_admin boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,48}$'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.member_role not null default 'editor',
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index workspace_members_user_idx on public.workspace_members (user_id);

create table public.invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email text not null,
  role public.member_role not null default 'editor',
  token_hash text not null unique,
  invited_by uuid references auth.users (id) on delete set null,
  expires_at timestamptz not null default now() + interval '14 days',
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);
create index invites_workspace_idx on public.invites (workspace_id);

create table public.channels (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  provider public.provider not null,
  external_id text not null,
  name text not null,
  handle text,
  avatar_url text,
  status public.channel_status not null default 'active',
  scopes text[] not null default '{}',
  meta jsonb not null default '{}',
  token_expires_at timestamptz,
  connected_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider, external_id),
  unique (id, workspace_id)
);
create index channels_workspace_idx on public.channels (workspace_id);

-- Encrypted OAuth tokens. Service role only.
create table public.channel_secrets (
  channel_id uuid primary key references public.channels (id) on delete cascade,
  access_token_enc text not null,
  refresh_token_enc text,
  updated_at timestamptz not null default now()
);

create table public.media (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  storage_path text not null unique,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  alt_text text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index media_workspace_idx on public.media (workspace_id, created_at desc);

create table public.posts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title text,
  content text not null default '',
  media_ids uuid[] not null default '{}',
  status public.post_status not null default 'draft',
  scheduled_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, workspace_id),
  constraint scheduled_posts_have_a_time check (status = 'draft' or scheduled_at is not null)
);
create index posts_workspace_time_idx on public.posts (workspace_id, scheduled_at desc);

create table public.post_targets (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null,
  workspace_id uuid not null,
  channel_id uuid not null,
  content_override text,
  status public.target_status not null default 'pending',
  attempts int not null default 0,
  polls int not null default 0,
  state jsonb not null default '{}',
  next_attempt_at timestamptz,
  locked_at timestamptz,
  external_id text,
  external_url text,
  error text,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  unique (post_id, channel_id),
  -- Composite keys keep a target, its post and its channel in one workspace.
  foreign key (post_id, workspace_id) references public.posts (id, workspace_id) on delete cascade,
  foreign key (channel_id, workspace_id) references public.channels (id, workspace_id) on delete cascade
);
create index post_targets_due_idx on public.post_targets (next_attempt_at) where status = 'pending';
create index post_targets_post_idx on public.post_targets (post_id);

create table public.api_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  key_prefix text not null,
  key_hash text not null unique,
  created_by uuid references auth.users (id) on delete set null,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index api_keys_workspace_idx on public.api_keys (workspace_id);

-- ---------------------------------------------------------------------------
-- Helper functions used by RLS
-- ---------------------------------------------------------------------------
create function public.is_member(ws uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.workspace_members m
    where m.workspace_id = ws and m.user_id = (select auth.uid())
  );
$$;

create function public.has_role(ws uuid, roles public.member_role[])
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.workspace_members m
    where m.workspace_id = ws
      and m.user_id = (select auth.uid())
      and m.role = any (roles)
  );
$$;

create function public.shares_workspace(other uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_members mine
    join public.workspace_members theirs on theirs.workspace_id = mine.workspace_id
    where mine.user_id = (select auth.uid()) and theirs.user_id = other
  );
$$;

-- Storage objects are stored as "<workspace_id>/<file>". Returns null when the
-- first path segment is not a uuid, which makes every policy check fail closed.
create function public.path_workspace(object_name text)
returns uuid
language plpgsql immutable set search_path = ''
as $$
begin
  return split_part(object_name, '/', 1)::uuid;
exception when others then
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------
-- Creates a profile for every new auth user. The very first user on the
-- instance becomes the instance admin.
create function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('fanout_first_user'));
  insert into public.profiles (id, email, full_name, is_instance_admin)
  values (
    new.id,
    coalesce(new.email, ''),
    new.raw_user_meta_data ->> 'full_name',
    not exists (select 1 from public.profiles)
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.touch_updated_at()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger posts_touch before update on public.posts
  for each row execute function public.touch_updated_at();
create trigger channels_touch before update on public.channels
  for each row execute function public.touch_updated_at();
create trigger channel_secrets_touch before update on public.channel_secrets
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Publisher functions (service role only)
-- ---------------------------------------------------------------------------
-- Rolls the per-channel target states up into the post status.
create function public.refresh_post_status(p_post uuid)
returns public.post_status
language plpgsql security definer set search_path = ''
as $$
declare
  current_status public.post_status;
  n_total int;
  n_published int;
  n_failed int;
  n_open int;
  n_running int;
  next_status public.post_status;
begin
  select status into current_status from public.posts where id = p_post for update;
  if current_status is null or current_status = 'draft' then
    return current_status;
  end if;

  select
    count(*) filter (where status <> 'cancelled'),
    count(*) filter (where status = 'published'),
    count(*) filter (where status = 'failed'),
    count(*) filter (where status in ('pending', 'publishing')),
    count(*) filter (where status = 'publishing' or attempts > 0 or polls > 0)
  into n_total, n_published, n_failed, n_open, n_running
  from public.post_targets where post_id = p_post;

  if n_open > 0 then
    if n_published = 0 and n_failed = 0 and n_running = 0 then
      next_status := 'scheduled';
    else
      next_status := 'publishing';
    end if;
  elsif n_total = 0 then
    next_status := 'failed';
  elsif n_published = n_total then
    next_status := 'published';
  elsif n_published > 0 then
    next_status := 'partial';
  else
    next_status := 'failed';
  end if;

  update public.posts set status = next_status where id = p_post and status <> next_status;
  return next_status;
end;
$$;

-- Atomically claims due targets. "for update skip locked" lets several
-- publisher runs overlap without ever handing the same target to two of them.
create function public.claim_due_targets(batch_size int default 5, only_post uuid default null)
returns setof public.post_targets
language plpgsql security definer set search_path = ''
as $$
declare
  claimed uuid[];
begin
  with due as (
    select t.id
    from public.post_targets t
    join public.posts p on p.id = t.post_id
    where t.status = 'pending'
      and p.status in ('scheduled', 'publishing')
      and p.scheduled_at <= now()
      and (t.next_attempt_at is null or t.next_attempt_at <= now())
      and (only_post is null or t.post_id = only_post)
    order by p.scheduled_at, t.created_at
    limit greatest(batch_size, 1)
    for update of t skip locked
  ),
  upd as (
    update public.post_targets t
    set status = 'publishing', locked_at = now(), attempts = t.attempts + 1
    from due
    where t.id = due.id
    returning t.id
  )
  select array_agg(id) into claimed from upd;

  if claimed is null then
    return;
  end if;

  update public.posts p
  set status = 'publishing'
  where p.status = 'scheduled'
    and p.id in (select t.post_id from public.post_targets t where t.id = any (claimed));

  return query select * from public.post_targets t where t.id = any (claimed);
end;
$$;

-- A target stuck in "publishing" means a run died before recording a result.
-- The post may or may not have gone out, so it is failed with a clear note
-- instead of being retried automatically (a retry could publish it twice).
create function public.fail_stale_targets(older_than interval default interval '20 minutes')
returns int
language plpgsql security definer set search_path = ''
as $$
declare
  affected uuid[];
  post uuid;
begin
  with upd as (
    update public.post_targets
    set status = 'failed',
        locked_at = null,
        error = 'Publishing stopped before a result was recorded. Check the channel before retrying so the post is not published twice.'
    where status = 'publishing' and locked_at < now() - older_than
    returning post_id
  )
  select array_agg(distinct post_id) into affected from upd;

  if affected is null then
    return 0;
  end if;

  foreach post in array affected loop
    perform public.refresh_post_status(post);
  end loop;
  return array_length(affected, 1);
end;
$$;

revoke execute on function public.refresh_post_status(uuid) from public, anon, authenticated;
revoke execute on function public.claim_due_targets(int, uuid) from public, anon, authenticated;
revoke execute on function public.fail_stale_targets(interval) from public, anon, authenticated;
grant execute on function public.refresh_post_status(uuid) to service_role;
grant execute on function public.claim_due_targets(int, uuid) to service_role;
grant execute on function public.fail_stale_targets(interval) to service_role;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke all on
  public.profiles, public.workspaces, public.workspace_members, public.invites,
  public.channels, public.channel_secrets, public.media, public.posts,
  public.post_targets, public.api_keys
from anon, authenticated;

grant all on
  public.profiles, public.workspaces, public.workspace_members, public.invites,
  public.channels, public.channel_secrets, public.media, public.posts,
  public.post_targets, public.api_keys
to service_role;

grant select, update (full_name) on public.profiles to authenticated;
grant select, update (name) on public.workspaces to authenticated;
grant select on public.workspace_members, public.invites, public.channels to authenticated;
grant select, insert, update, delete on public.media, public.posts, public.post_targets to authenticated;
-- key_hash is deliberately left out.
grant select (id, workspace_id, name, key_prefix, created_by, last_used_at, revoked_at, created_at)
  on public.api_keys to authenticated;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.invites enable row level security;
alter table public.channels enable row level security;
alter table public.channel_secrets enable row level security;
alter table public.media enable row level security;
alter table public.posts enable row level security;
alter table public.post_targets enable row level security;
alter table public.api_keys enable row level security;

create policy "profiles: read self and teammates" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or public.shares_workspace(id));
create policy "profiles: update self" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "workspaces: members read" on public.workspaces
  for select to authenticated using (public.is_member(id));
create policy "workspaces: admins rename" on public.workspaces
  for update to authenticated
  using (public.has_role(id, array['owner', 'admin']::public.member_role[]))
  with check (public.has_role(id, array['owner', 'admin']::public.member_role[]));

create policy "members: members read" on public.workspace_members
  for select to authenticated using (public.is_member(workspace_id));

create policy "invites: admins read" on public.invites
  for select to authenticated
  using (public.has_role(workspace_id, array['owner', 'admin']::public.member_role[]));

create policy "channels: members read" on public.channels
  for select to authenticated using (public.is_member(workspace_id));

-- channel_secrets: no policies on purpose.

create policy "media: members read" on public.media
  for select to authenticated using (public.is_member(workspace_id));
create policy "media: editors write" on public.media
  for insert to authenticated
  with check (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]));
create policy "media: editors update" on public.media
  for update to authenticated
  using (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]))
  with check (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]));
create policy "media: editors delete" on public.media
  for delete to authenticated
  using (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]));

create policy "posts: members read" on public.posts
  for select to authenticated using (public.is_member(workspace_id));
create policy "posts: editors insert" on public.posts
  for insert to authenticated
  with check (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]));
create policy "posts: editors update" on public.posts
  for update to authenticated
  using (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]))
  with check (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]));
create policy "posts: editors delete" on public.posts
  for delete to authenticated
  using (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]));

create policy "targets: members read" on public.post_targets
  for select to authenticated using (public.is_member(workspace_id));
create policy "targets: editors insert" on public.post_targets
  for insert to authenticated
  with check (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]));
create policy "targets: editors update" on public.post_targets
  for update to authenticated
  using (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]))
  with check (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]));
create policy "targets: editors delete" on public.post_targets
  for delete to authenticated
  using (public.has_role(workspace_id, array['owner', 'admin', 'editor']::public.member_role[]));

create policy "api keys: admins read" on public.api_keys
  for select to authenticated
  using (public.has_role(workspace_id, array['owner', 'admin']::public.member_role[]));

-- ---------------------------------------------------------------------------
-- Storage: private "media" bucket, objects keyed by workspace id
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('media', 'media', false)
on conflict (id) do nothing;

create policy "fanout media: members read" on storage.objects
  for select to authenticated
  using (bucket_id = 'media' and public.is_member(public.path_workspace(name)));
create policy "fanout media: editors upload" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'media'
    and public.has_role(public.path_workspace(name), array['owner', 'admin', 'editor']::public.member_role[])
  );
create policy "fanout media: editors delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'media'
    and public.has_role(public.path_workspace(name), array['owner', 'admin', 'editor']::public.member_role[])
  );
