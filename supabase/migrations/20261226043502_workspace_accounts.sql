create table public.workspace_people (
  id uuid primary key default gen_random_uuid(),
  display_name text not null unique,
  position text not null default '',
  aliases text[] not null default '{}',
  user_id uuid unique references auth.users (id) on delete set null,
  role text not null default 'member' check (role in ('member', 'manager', 'admin')),
  enabled boolean not null default true,
  sessions_valid_after timestamptz
);

create schema workspace_auth_internal;
revoke all on schema workspace_auth_internal from public, anon, authenticated;
grant usage on schema workspace_auth_internal to service_role;

create table public.workspace_activation_codes (
  person_id uuid primary key references public.workspace_people on delete cascade,
  code_hash text not null,
  purpose text not null default 'activation' check (purpose in ('activation', 'recovery')),
  issued_by uuid references auth.users on delete set null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  claim_id uuid,
  claimed_at timestamptz
);

create table public.workspace_account_log (
  id bigint generated always as identity primary key,
  person_id uuid references public.workspace_people on delete set null,
  actor_id uuid,
  action text not null,
  occurred_at timestamptz not null default now()
);

alter table public.workspace_people enable row level security;
alter table public.workspace_activation_codes enable row level security;
alter table public.workspace_account_log enable row level security;
revoke all on public.workspace_people, public.workspace_activation_codes, public.workspace_account_log
  from public, anon, authenticated;
grant select (id, display_name, position, user_id, role, enabled) on public.workspace_people to authenticated;
grant all on public.workspace_people, public.workspace_activation_codes to service_role;
grant select, insert on public.workspace_account_log to service_role;
create policy workspace_own_profile on public.workspace_people for select to authenticated
  using (enabled and user_id = (select auth.uid()));

create function public.workspace_sync_people()
returns void language plpgsql set search_path = '' as $$
declare
  person record;
  matches uuid[];
begin
  perform pg_catalog.pg_advisory_xact_lock(26043502);
  for person in
    select btrim(item->>'name') as name, coalesce(item->>'position', '') as position,
      array(select btrim(value) from jsonb_array_elements_text(
        case when jsonb_typeof(item->'aliases') = 'array' then item->'aliases' else '[]'::jsonb end
      ) where btrim(value) <> '') as aliases
    from public.calendar_settings s cross join lateral jsonb_array_elements(s.value) as item
    where s.key = 'responsible_people' and btrim(item->>'name') not in ('', 'กลุ่ม กพส.')
  loop
    select array_agg(p.id) into matches from public.workspace_people p
    where p.display_name = person.name;
    if matches is null then
      select array_agg(p.id) into matches from public.workspace_people p
      where (p.display_name = any(person.aliases) or person.name = any(p.aliases))
        and not exists (select 1 from public.calendar_settings s
          cross join lateral jsonb_array_elements(s.value) as item
          where s.key = 'responsible_people' and btrim(item->>'name') = p.display_name);
    end if;
    if matches is null then
      insert into public.workspace_people (display_name, position, aliases)
      values (person.name, person.position, person.aliases);
    elsif cardinality(matches) = 1 then
      update public.workspace_people p set display_name = person.name, position = person.position,
        aliases = array(select distinct a from unnest(p.aliases || person.aliases || p.display_name) as a
          where a <> person.name)
      where p.id = matches[1];
    end if;
  end loop;
end;
$$;

create function public.workspace_issue_code(person uuid, issuer uuid, digest text, mode text default 'activation')
returns boolean language plpgsql set search_path = '' as $$
begin
  perform 1 from public.workspace_people where id = person and enabled and
    ((mode = 'activation' and user_id is null)
      or (mode = 'recovery' and user_id is not null and role <> 'admin'))
  for update;
  if not found then return false; end if;
  insert into public.workspace_activation_codes (person_id, code_hash, purpose, issued_by, expires_at)
  values (person, digest, mode, issuer, now() + interval '10 minutes')
  on conflict (person_id) do update set code_hash = excluded.code_hash,
    purpose = excluded.purpose, issued_by = excluded.issued_by,
    expires_at = excluded.expires_at, attempts = 0, claim_id = null, claimed_at = null
  where workspace_activation_codes.claimed_at is null
    or workspace_activation_codes.claimed_at < now() - interval '2 minutes';
  if not found then return false; end if;
  insert into public.workspace_account_log (person_id, actor_id, action)
  values (person, issuer, case when mode = 'recovery' then 'recovery_issued' else 'code_issued' end);
  return true;
end;
$$;

create function public.workspace_claim_code(person uuid, digest text, mode text default 'activation')
returns uuid language plpgsql set search_path = '' as $$
declare
  claim uuid;
begin
  perform 1 from public.workspace_people where id = person and enabled and
    ((mode = 'activation' and user_id is null)
      or (mode = 'recovery' and user_id is not null and role <> 'admin'))
  for update;
  if not found then return null; end if;
  update public.workspace_activation_codes set attempts = attempts + 1,
    claim_id = case when code_hash = digest then gen_random_uuid() end,
    claimed_at = case when code_hash = digest then now() end
  where person_id = person and purpose = mode and claim_id is null and attempts < 5 and expires_at > now()
  returning claim_id into claim;
  if claim is not null and mode = 'recovery' then
    update public.workspace_people set sessions_valid_after = clock_timestamp() where id = person;
  end if;
  return claim;
end;
$$;

create function public.workspace_finish_activation(person uuid, claim uuid, account uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform 1 from public.workspace_people where id = person and enabled and user_id is null for update;
  if not found then return false; end if;
  if not exists (select 1 from public.workspace_activation_codes
    where person_id = person and purpose = 'activation'
      and claim_id = claim and claimed_at > now() - interval '2 minutes')
    then return false;
  end if;
  update public.workspace_people set user_id = account where id = person;
  delete from public.workspace_activation_codes where person_id = person;
  insert into public.workspace_account_log (person_id, actor_id, action) values (person, account, 'activated');
  return true;
end;
$$;

create function public.workspace_finish_recovery(person uuid, claim uuid, account uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform 1 from public.workspace_people where id = person and user_id = account
    and enabled and role <> 'admin' for update;
  if not found then return false; end if;
  if not exists (select 1 from public.workspace_activation_codes
    where person_id = person and purpose = 'recovery'
      and claim_id = claim and claimed_at > now() - interval '2 minutes')
    then return false;
  end if;
  update public.workspace_people set sessions_valid_after = clock_timestamp() where id = person;
  delete from public.workspace_activation_codes where person_id = person;
  insert into public.workspace_account_log (person_id, actor_id, action) values (person, account, 'password_recovered');
  return true;
end;
$$;

create function public.workspace_password_changed(person uuid, account uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  update public.workspace_people set sessions_valid_after = clock_timestamp()
    where id = person and user_id = account and enabled;
  if not found then return false; end if;
  delete from public.workspace_activation_codes where person_id = person and purpose = 'recovery'
    and claim_id is null;
  insert into public.workspace_account_log (person_id, actor_id, action) values (person, account, 'password_changed');
  return true;
end;
$$;

create function workspace_auth_internal.activation_account(person uuid)
returns table (id uuid, email text) language sql stable security definer set search_path = '' as $$
  select u.id, u.email from public.workspace_people p join auth.users u
    on u.email = 'staff-' || p.id || '@workspace.invalid'
    and u.raw_app_meta_data->>'workspace_person' = p.id::text
  where p.id = person and p.enabled and p.user_id is null;
$$;

create function workspace_auth_internal.login_account(person uuid)
returns table (id uuid, email text) language sql stable security definer set search_path = '' as $$
  select u.id, u.email from public.workspace_people p join auth.users u on u.id = p.user_id
  where p.id = person and p.enabled and not exists (
    select 1 from public.workspace_activation_codes c where c.person_id = p.id
    and c.purpose = 'recovery' and c.claimed_at > now() - interval '2 minutes'
  );
$$;

create function public.workspace_recovery_account(person uuid, claim uuid)
returns uuid language sql stable set search_path = '' as $$
  select p.user_id from public.workspace_people p join public.workspace_activation_codes c on c.person_id = p.id
  where p.id = person and p.enabled and p.role <> 'admin' and c.purpose = 'recovery'
    and c.claim_id = claim and c.claimed_at > now() - interval '2 minutes';
$$;

create function public.workspace_revoke_code(person uuid, actor uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform 1 from public.workspace_people where id = person for update;
  if exists (select 1 from public.workspace_activation_codes where person_id = person
    and claimed_at > now() - interval '2 minutes') then return false;
  end if;
  delete from public.workspace_activation_codes where person_id = person;
  if found then
    insert into public.workspace_account_log (person_id, actor_id, action) values (person, actor, 'code_revoked');
  end if;
  return true;
end;
$$;

create function public.workspace_set_access(person uuid, actor uuid, next_role text, next_enabled boolean)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(26043503);
  if not exists (select 1 from public.workspace_people p
    where p.user_id = actor and p.enabled and p.role = 'admin') then return false;
  end if;
  perform 1 from public.workspace_people where id = person for update;
  if exists (select 1 from public.workspace_activation_codes where person_id = person
    and claimed_at > now() - interval '2 minutes') then return false;
  end if;
  update public.workspace_people p set role = next_role, enabled = next_enabled,
    sessions_valid_after = case when not next_enabled then now() else p.sessions_valid_after end
  where p.id = person and p.user_id is distinct from actor
    and (p.user_id is not null or next_role = 'member');
  if not found then return false; end if;
  if not next_enabled or next_role = 'admin' then
    delete from public.workspace_activation_codes where person_id = person;
  end if;
  insert into public.workspace_account_log (person_id, actor_id, action)
  values (person, actor, case when next_enabled then 'access_updated' else 'access_suspended' end);
  return true;
end;
$$;

create function workspace_auth_internal.session_active(account uuid, session uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from auth.sessions s join public.workspace_people p on p.user_id = s.user_id
    where s.id = session and s.user_id = account and p.enabled
    and (p.sessions_valid_after is null or s.created_at > p.sessions_valid_after)
    and (s.not_after is null or s.not_after > now()));
$$;

revoke execute on all functions in schema workspace_auth_internal from public, anon, authenticated;
grant execute on all functions in schema workspace_auth_internal to service_role;

create function public.workspace_auth_account(person uuid)
returns table (id uuid, email text) language sql stable set search_path = '' as $$
  select * from workspace_auth_internal.activation_account(person);
$$;

create function public.workspace_login_account(person uuid)
returns table (id uuid, email text) language sql stable set search_path = '' as $$
  select * from workspace_auth_internal.login_account(person);
$$;

create function public.workspace_session_active(account uuid, session uuid)
returns boolean language sql stable set search_path = '' as $$
  select workspace_auth_internal.session_active(account, session);
$$;

revoke execute on function public.workspace_sync_people(),
  public.workspace_issue_code(uuid, uuid, text, text), public.workspace_claim_code(uuid, text, text),
  public.workspace_finish_activation(uuid, uuid, uuid), public.workspace_auth_account(uuid),
  public.workspace_login_account(uuid), public.workspace_revoke_code(uuid, uuid),
  public.workspace_set_access(uuid, uuid, text, boolean), public.workspace_session_active(uuid, uuid),
  public.workspace_finish_recovery(uuid, uuid, uuid), public.workspace_password_changed(uuid, uuid),
  public.workspace_recovery_account(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.workspace_sync_people(),
  public.workspace_issue_code(uuid, uuid, text, text), public.workspace_claim_code(uuid, text, text),
  public.workspace_finish_activation(uuid, uuid, uuid), public.workspace_auth_account(uuid),
  public.workspace_login_account(uuid), public.workspace_revoke_code(uuid, uuid),
  public.workspace_set_access(uuid, uuid, text, boolean), public.workspace_session_active(uuid, uuid),
  public.workspace_finish_recovery(uuid, uuid, uuid), public.workspace_password_changed(uuid, uuid),
  public.workspace_recovery_account(uuid, uuid)
  to service_role;

select public.workspace_sync_people();
