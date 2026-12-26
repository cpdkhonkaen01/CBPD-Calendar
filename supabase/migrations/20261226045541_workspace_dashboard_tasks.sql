create function workspace_auth_internal.current_person_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select p.id from public.workspace_people p join auth.sessions s on s.user_id = p.user_id
  where p.enabled and p.user_id = (select auth.uid())
    and s.id = nullif((select auth.jwt())->>'session_id', '')::uuid
    and (p.sessions_valid_after is null or s.created_at > p.sessions_valid_after)
    and (s.not_after is null or s.not_after > now());
$$;

revoke execute on function workspace_auth_internal.current_person_id() from public, anon;
grant usage on schema workspace_auth_internal to authenticated;
grant execute on function workspace_auth_internal.current_person_id() to authenticated;

create table public.workspace_tasks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default workspace_auth_internal.current_person_id()
    references public.workspace_people on delete restrict,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  notes text not null default '' check (char_length(notes) <= 3000),
  due_on date,
  status text not null default 'todo'
    check (status in ('todo', 'doing', 'review', 'done', 'on_hold', 'cancelled')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

create index workspace_tasks_owner_due on public.workspace_tasks (owner_id, due_on, created_at desc, id)
  where archived_at is null;

alter table public.workspace_tasks enable row level security;
revoke all on public.workspace_tasks from public, anon, authenticated;
grant select on public.workspace_tasks to authenticated;
grant insert (id, title, notes, due_on, status, priority) on public.workspace_tasks to authenticated;
grant update (title, notes, due_on, status, priority, archived_at) on public.workspace_tasks to authenticated;

create policy workspace_task_read on public.workspace_tasks for select to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()));
create policy workspace_task_insert on public.workspace_tasks for insert to authenticated
  with check (owner_id = (select workspace_auth_internal.current_person_id()));
create policy workspace_task_update on public.workspace_tasks for update to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()) and archived_at is null)
  with check (owner_id = (select workspace_auth_internal.current_person_id()));

create function public.workspace_task_counts()
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'open', count(*) filter (where status not in ('done', 'cancelled')),
    'overdue', count(*) filter (where status not in ('done', 'cancelled')
      and due_on < (now() at time zone 'Asia/Bangkok')::date),
    'done', count(*) filter (where status = 'done')
  ) from public.workspace_tasks where archived_at is null;
$$;
revoke execute on function public.workspace_task_counts() from public, anon, service_role;
grant execute on function public.workspace_task_counts() to authenticated;

create function public.workspace_group_agenda(person uuid)
returns jsonb language sql stable set search_path = '' as $$
  with names as (
    select distinct p.id, name, name = p.display_name as canonical,
      btrim(regexp_replace(regexp_replace(name, '^\s*\([^)]*\)\s*', ''), '\s+', ' ', 'g')) as normalized
    from public.workspace_people p cross join lateral unnest(p.aliases || p.display_name) name
  ), day as (
    select (now() at time zone 'Asia/Bangkok')::date as today
  ), matching as (
    select t.id, t.title, t.start_date, coalesce(t.end_date, t.start_date) as end_date,
      t.start_time, t.end_time, t.location
    from public.calendar_tasks t cross join day d
    where t.start_date <= d.today + 6 and coalesce(t.end_date, t.start_date) >= d.today
      and exists (
        select 1 from jsonb_array_elements_text(case when jsonb_typeof(t.owners) = 'array'
          then t.owners else '[]'::jsonb end) as owners(owner_name)
        cross join lateral (
          select min(n.id::text)::uuid as id from names n where n.name = owners.owner_name
            and (n.canonical or not exists (
              select 1 from names e where e.name = owners.owner_name and e.canonical
            ))
            having count(distinct n.id) = 1
          union
          select min(n.id::text)::uuid from names n
            where not exists (select 1 from names e where e.name = owners.owner_name)
              and n.normalized = btrim(regexp_replace(regexp_replace(owners.owner_name,
                '^\s*\([^)]*\)\s*', ''), '\s+', ' ', 'g'))
            having count(distinct n.id) = 1
        ) as matched
        where matched.id = person
      )
  )
  select jsonb_build_object('today', d.today, 'tomorrow', d.today + 1,
    'today_count', (select count(*) from matching m where d.today between m.start_date and m.end_date),
    'tomorrow_count', (select count(*) from matching m where d.today + 1 between m.start_date and m.end_date),
    'appointments', coalesce((select jsonb_agg(to_jsonb(m)) from (
      select * from matching order by start_date, start_time, id limit 100
    ) m), '[]'::jsonb))
  from day d;
$$;
revoke execute on function public.workspace_group_agenda(uuid) from public, anon, authenticated;
grant execute on function public.workspace_group_agenda(uuid) to service_role;

create table public.workspace_group_uploads (
  path text primary key,
  uploader uuid not null references public.workspace_people on delete restrict,
  name text not null,
  mime_type text not null,
  bytes integer not null check (bytes between 1 and 5242880),
  expires_at timestamptz not null default now() + interval '2 hours'
);

alter table public.workspace_group_uploads enable row level security;
revoke all on public.workspace_group_uploads from public, anon, authenticated;
grant select, insert, delete on public.workspace_group_uploads to service_role;
grant update (expires_at) on public.workspace_group_uploads to service_role;

create function public.workspace_save_group_task(actor uuid, operation text, data jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  task_id text := data->>'id';
  current_row public.calendar_tasks%rowtype;
  requested jsonb;
  saved jsonb;
  upload public.workspace_group_uploads%rowtype;
  task_attachments jsonb := '[]';
  object_path text;
begin
  if operation not in ('create', 'update') or coalesce(task_id, '') = '' then return null; end if;
  if not exists (select 1 from public.workspace_people where id = actor and enabled and user_id is not null)
    then return null;
  end if;
  if operation = 'update' then
    select * into current_row from public.calendar_tasks where id = task_id for update;
    if not found then return null; end if;
  end if;

  for requested in select value from jsonb_array_elements(data->'attachments') loop
    select value into saved from jsonb_array_elements(coalesce(current_row.attachments, '[]'::jsonb))
      where coalesce(nullif(value->>'storagePath', ''), nullif(value->>'path', ''), value->>'id')
        = coalesce(nullif(requested->>'storagePath', ''), nullif(requested->>'path', ''), requested->>'id')
      limit 1;
    if not found then
      object_path := coalesce(nullif(requested->>'storagePath', ''), nullif(requested->>'path', ''));
      select * into upload from public.workspace_group_uploads
        where path = object_path and uploader = actor and expires_at > now() for update;
      if not found or not exists (
        select 1 from storage.objects o where o.bucket_id = 'calendar-attachments' and o.name = object_path
          and o.metadata->>'size' = upload.bytes::text
      ) then raise exception 'File was not uploaded by this account or is not available' using errcode = '22023';
      end if;
      saved := jsonb_build_object('id', object_path, 'storage', 'supabase', 'bucket', 'calendar-attachments',
        'path', object_path, 'storagePath', object_path, 'name', upload.name, 'size', upload.bytes, 'type', upload.mime_type);
      delete from public.workspace_group_uploads where path = object_path;
    end if;
    task_attachments := task_attachments || jsonb_build_array(saved);
  end loop;

  if operation = 'create' then
    insert into public.calendar_tasks
      (id, title, description, start_date, end_date, start_time, end_time, task_type, owners, location, attachments)
    values (task_id, data->>'title', data->>'description', (data->>'start_date')::date, (data->>'end_date')::date,
      (data->>'start_time')::time, (data->>'end_time')::time, data->>'task_type', data->'owners',
      data->>'location', task_attachments)
    returning * into current_row;
  else
    update public.calendar_tasks t set title = data->>'title', description = data->>'description',
      start_date = (data->>'start_date')::date, end_date = (data->>'end_date')::date,
      start_time = (data->>'start_time')::time, end_time = (data->>'end_time')::time,
      task_type = data->>'task_type', owners = data->'owners', location = data->>'location',
      attachments = task_attachments, updated_at = now()
    where t.id = task_id returning * into current_row;
  end if;
  return to_jsonb(current_row);
end;
$$;
revoke execute on function public.workspace_save_group_task(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.workspace_save_group_task(uuid, text, jsonb) to service_role;
