create extension if not exists pgcrypto;

create table if not exists public.community_reports (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references auth.users(id) on delete cascade,
  line text not null check (char_length(line) between 1 and 40),
  direction text not null check (char_length(direction) between 1 and 100),
  location text not null check (char_length(location) between 1 and 160),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  confirmations integer not null default 1 check (confirmations >= 1),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 minutes'
);
create index if not exists community_reports_active_idx on public.community_reports (expires_at desc, created_at desc);
create index if not exists community_reports_author_created_idx on public.community_reports (author_id, created_at desc);

create table if not exists public.community_report_false_flags (
  report_id uuid not null references public.community_reports(id) on delete cascade,
  flagger_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (report_id, flagger_id)
);

create table if not exists public.app_user_status (
  user_id uuid primary key references auth.users(id) on delete cascade,
  warnings integer not null default 0,
  blocked boolean not null default false,
  last_notice text,
  updated_at timestamptz not null default now()
);

alter table public.community_reports enable row level security;
alter table public.community_report_false_flags enable row level security;
alter table public.app_user_status enable row level security;

create or replace function public.confirm_community_report(p_report_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare changed integer;
begin
  update public.community_reports
  set confirmations = confirmations + 1, expires_at = now() + interval '30 minutes'
  where id = p_report_id and expires_at > now();
  get diagnostics changed = row_count;
  return changed = 1;
end;
$$;

create or replace function public.flag_community_report_false(p_report_id uuid, p_flagger_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  report_author uuid;
  flag_count integer;
  inserted integer;
  old_warnings integer;
  now_blocked boolean;
begin
  select author_id into report_author from public.community_reports where id = p_report_id and expires_at > now() for update;
  if report_author is null then return jsonb_build_object('removed', false, 'flag_count', 0); end if;
  if report_author = p_flagger_id then raise exception 'Cannot flag own report'; end if;
  insert into public.community_report_false_flags(report_id, flagger_id) values (p_report_id, p_flagger_id) on conflict do nothing;
  get diagnostics inserted = row_count;
  select count(*) into flag_count from public.community_report_false_flags where report_id = p_report_id;
  if flag_count < 2 then return jsonb_build_object('removed', false, 'flag_count', flag_count, 'duplicate', inserted = 0); end if;

  insert into public.app_user_status(user_id) values (report_author) on conflict do nothing;
  select warnings into old_warnings from public.app_user_status where user_id = report_author for update;
  now_blocked := old_warnings >= 1;
  update public.app_user_status set warnings = old_warnings + 1, blocked = now_blocked, updated_at = now() where user_id = report_author;
  delete from public.community_reports where id = p_report_id;
  return jsonb_build_object('removed', true, 'flag_count', flag_count, 'author_id', report_author, 'warnings', old_warnings + 1, 'blocked', now_blocked);
end;
$$;

revoke all on public.community_reports, public.community_report_false_flags, public.app_user_status from anon, authenticated;

-- The Edge Function uses the server-only service_role key.
grant select, insert, update, delete on public.community_reports to service_role;
grant select, insert, update, delete on public.community_report_false_flags to service_role;
grant select, insert, update, delete on public.app_user_status to service_role;
revoke all on function public.confirm_community_report(uuid) from public, anon, authenticated;
revoke all on function public.flag_community_report_false(uuid, uuid) from public, anon, authenticated;
grant execute on function public.confirm_community_report(uuid) to service_role;
grant execute on function public.flag_community_report_false(uuid, uuid) to service_role;
