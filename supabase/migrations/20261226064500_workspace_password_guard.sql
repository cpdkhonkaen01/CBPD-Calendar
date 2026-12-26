-- Additive only. Keep this Vault key for as long as short passwords are supported.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'workspace_password_pepper') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'workspace_password_pepper');
  end if;
end;
$$;

create table workspace_auth_internal.password_attempts (
  person_id uuid primary key references public.workspace_people(id) on delete cascade,
  window_start timestamptz not null,
  attempts integer not null check (attempts between 1 and 5)
);
alter table workspace_auth_internal.password_attempts enable row level security;
revoke all on workspace_auth_internal.password_attempts from public, anon, authenticated;

-- Reserve before authentication so concurrent requests share one budget.
-- No password or password digest is sent to Postgres by the Edge function.
create function workspace_auth_internal.password_key(person uuid, reserve_attempt boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare
  cutoff timestamptz := now() - interval '15 minutes';
  derived_key text;
begin
  if not exists (select 1 from public.workspace_people where id = person and enabled) then
    return null;
  end if;
  if reserve_attempt then
    insert into workspace_auth_internal.password_attempts as a (person_id, window_start, attempts)
      values (person, now(), 1)
    on conflict (person_id) do update set
      window_start = case when a.window_start <= cutoff then now() else a.window_start end,
      attempts = case when a.window_start <= cutoff then 1 else a.attempts + 1 end
    where a.window_start <= cutoff or a.attempts < 5;
    if not found then return null; end if;
  end if;
  select encode(extensions.hmac(person::text, s.decrypted_secret, 'sha256'), 'hex')
    into strict derived_key from vault.decrypted_secrets s where s.name = 'workspace_password_pepper';
  return derived_key;
end;
$$;
create function public.workspace_password_key(person uuid, reserve_attempt boolean)
returns text language sql set search_path = '' as $$
  select workspace_auth_internal.password_key(person, reserve_attempt);
$$;
create function public.workspace_clear_password_attempts(person uuid)
returns void language sql set search_path = '' as $$
  delete from workspace_auth_internal.password_attempts where person_id = person;
$$;
grant select, delete on workspace_auth_internal.password_attempts to service_role;
revoke execute on function workspace_auth_internal.password_key(uuid, boolean),
  public.workspace_password_key(uuid, boolean), public.workspace_clear_password_attempts(uuid)
  from public, anon, authenticated;
grant execute on function workspace_auth_internal.password_key(uuid, boolean),
  public.workspace_password_key(uuid, boolean), public.workspace_clear_password_attempts(uuid)
  to service_role;
