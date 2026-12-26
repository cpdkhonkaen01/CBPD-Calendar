create schema if not exists vault;
create schema if not exists extensions;
create extension if not exists supabase_vault with schema vault;
create extension if not exists pgcrypto with schema extensions;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'workspace_activation_hmac') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'workspace_activation_hmac');
  end if;
end;
$$;

create function workspace_auth_internal.activation_digest(person uuid, code text, purpose text)
returns text language sql stable security definer set search_path = '' as $$
  select encode(extensions.hmac(
    purpose || ':' || person || ':' || code, secret.decrypted_secret, 'sha256'
  ), 'hex') from vault.decrypted_secrets secret
  where secret.name = 'workspace_activation_hmac' and code ~ '^[0-9]{6}$'
    and purpose in ('activation', 'recovery');
$$;
revoke execute on function workspace_auth_internal.activation_digest(uuid, text, text)
  from public, anon, authenticated;
grant execute on function workspace_auth_internal.activation_digest(uuid, text, text) to service_role;

create function public.workspace_activation_digest(person uuid, code text, purpose text)
returns text language sql stable set search_path = '' as $$
  select workspace_auth_internal.activation_digest(person, code, purpose);
$$;
revoke execute on function public.workspace_activation_digest(uuid, text, text) from public, anon, authenticated;
grant execute on function public.workspace_activation_digest(uuid, text, text) to service_role;

alter table public.workspace_activation_codes drop constraint workspace_activation_codes_purpose_check;
alter table public.workspace_activation_codes add constraint workspace_activation_codes_purpose_check
  check (purpose in ('activation', 'recovery', 'bootstrap'));

create function public.workspace_prepare_first_admin(person uuid, digest text)
returns boolean language plpgsql set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(26052216);
  if coalesce(digest, '') !~ '^[0-9a-f]{64}$' then return false; end if;
  if exists (select 1 from public.workspace_people where role = 'admin' and (user_id is not null or id <> person))
    then return false;
  end if;
  perform 1 from public.workspace_people where id = person and enabled and user_id is null for update;
  if not found then return false; end if;
  if exists (select 1 from public.workspace_activation_codes where person_id = person and claim_id is not null
    and claimed_at > now() - interval '2 minutes') then return false;
  end if;
  update public.workspace_people set role = 'admin' where id = person;
  insert into public.workspace_activation_codes (person_id, code_hash, purpose, expires_at)
  values (person, digest, 'bootstrap', now() + interval '30 minutes')
  on conflict (person_id) do update set code_hash = excluded.code_hash, purpose = 'bootstrap',
    expires_at = excluded.expires_at, attempts = 0, claim_id = null, claimed_at = null, issued_by = null;
  insert into public.workspace_account_log (person_id, action) values (person, 'first_admin_prepared');
  return true;
end;
$$;

create function public.workspace_claim_bootstrap(person uuid, digest text)
returns uuid language plpgsql set search_path = '' as $$
declare claim uuid;
begin
  perform 1 from public.workspace_people where id = person and enabled and user_id is null and role = 'admin' for update;
  if not found then return null; end if;
  update public.workspace_activation_codes set purpose = 'activation', claim_id = gen_random_uuid(), claimed_at = now()
  where person_id = person and purpose = 'bootstrap' and code_hash = digest
    and expires_at > now() and claim_id is null
  returning claim_id into claim;
  return claim;
end;
$$;

revoke execute on function public.workspace_prepare_first_admin(uuid, text), public.workspace_claim_bootstrap(uuid, text)
  from public, anon, authenticated;
grant execute on function public.workspace_prepare_first_admin(uuid, text), public.workspace_claim_bootstrap(uuid, text)
  to service_role;

create function workspace_auth_internal.require_staff_activation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.workspace_people person
    join public.workspace_activation_codes request on request.person_id = person.id
    where person.id::text = new.raw_app_meta_data->>'workspace_person'
      and person.enabled and person.user_id is null and request.purpose = 'activation'
      and request.claim_id is not null and request.claimed_at > now() - interval '2 minutes'
      and new.email = 'staff-' || person.id || '@workspace.invalid'
  ) then raise exception 'Workspace account activation required' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke execute on function workspace_auth_internal.require_staff_activation() from public, anon, authenticated;
create trigger workspace_require_staff_activation before insert on auth.users
for each row execute function workspace_auth_internal.require_staff_activation();
