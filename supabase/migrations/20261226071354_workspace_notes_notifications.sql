create table public.workspace_notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default workspace_auth_internal.current_person_id() references public.workspace_people on delete restrict,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  content text not null default '' check (char_length(content) <= 20000),
  kind text not null default 'note' check (kind in ('note','meeting','sticky')),
  category text not null default '' check (char_length(category) <= 80),
  tags text[] not null default '{}' check (cardinality(tags) <= 15),
  color text not null default 'green' check (color in ('green','blue','purple','amber','neutral')),
  pinned boolean not null default false,
  project_id uuid references public.workspace_projects on delete set null,
  task_id uuid,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id,owner_id),
  foreign key (owner_id,task_id) references public.workspace_tasks(owner_id,id) on delete set null (task_id)
);
create index workspace_notes_owner_order on public.workspace_notes(owner_id,pinned desc,updated_at desc,id)
  where archived_at is null;

create table public.workspace_note_shares (
  note_id uuid not null,
  owner_id uuid not null default workspace_auth_internal.current_person_id(),
  person_id uuid not null references public.workspace_people on delete restrict,
  primary key (note_id,person_id),
  foreign key (note_id,owner_id) references public.workspace_notes(id,owner_id) on delete cascade,
  check (owner_id <> person_id)
);
create index workspace_note_shares_person on public.workspace_note_shares(person_id,note_id);
alter table public.workspace_notes enable row level security;
alter table public.workspace_note_shares enable row level security;
revoke all on public.workspace_notes, public.workspace_note_shares from public, anon, authenticated;
grant select on public.workspace_notes, public.workspace_note_shares to authenticated;
grant insert (id,title,content,kind,category,tags,color,pinned,project_id,task_id) on public.workspace_notes to authenticated;
grant update (title,content,kind,category,tags,color,pinned,project_id,task_id,archived_at) on public.workspace_notes to authenticated;
grant insert (note_id,person_id), delete on public.workspace_note_shares to authenticated;
create policy workspace_note_share_read on public.workspace_note_shares for select to authenticated
  using ((select workspace_auth_internal.current_person_id()) in (owner_id,person_id));
create policy workspace_note_share_add on public.workspace_note_shares for insert to authenticated
  with check (owner_id = (select workspace_auth_internal.current_person_id()));
create policy workspace_note_share_remove on public.workspace_note_shares for delete to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()));
create policy workspace_note_read on public.workspace_notes for select to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()) or (archived_at is null and exists (
    select 1 from public.workspace_note_shares s where s.note_id = id
      and s.person_id = (select workspace_auth_internal.current_person_id())
  )));
create policy workspace_note_add on public.workspace_notes for insert to authenticated with check (
  owner_id = (select workspace_auth_internal.current_person_id()) and
    (project_id is null or exists (select 1 from public.workspace_projects p where p.id = project_id and p.archived_at is null))
);
create policy workspace_note_update on public.workspace_notes for update to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()) and archived_at is null)
  with check (owner_id = (select workspace_auth_internal.current_person_id()));
create trigger workspace_note_touch before update on public.workspace_notes
for each row execute function workspace_auth_internal.touch_project();

create function public.workspace_note_to_task(source uuid, target uuid)
returns uuid language plpgsql set search_path = '' as $$
declare
  note public.workspace_notes%rowtype;
begin
  select * into note from public.workspace_notes
    where id = source and archived_at is null and owner_id = (select workspace_auth_internal.current_person_id())
    for update;
  if not found then return null; end if;
  if note.task_id is not null then return note.task_id; end if;
  insert into public.workspace_tasks(id,title,notes) values (target,note.title,left(note.content,3000));
  update public.workspace_notes set task_id = target where id = source;
  return target;
end;
$$;
revoke execute on function public.workspace_note_to_task(uuid,uuid) from public, anon, service_role;
grant execute on function public.workspace_note_to_task(uuid,uuid) to authenticated;

create function public.workspace_search_private(needle text)
returns jsonb language sql stable set search_path = '' as $$
  with term as (select lower(btrim(needle)) as q where char_length(btrim(needle)) between 2 and 120)
  select jsonb_build_object(
    'notes', coalesce((select jsonb_agg(r) from (select n.id,n.title,n.category from public.workspace_notes n, term
      where n.archived_at is null and strpos(lower(concat_ws(' ',n.title,n.content,n.category,array_to_string(n.tags,' '))),q) > 0
      order by n.pinned desc,n.updated_at desc,n.id limit 12) r), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(r) from (select n.id,n.title,n.starts_on from public.workspace_events n, term
      where n.archived_at is null and strpos(lower(concat_ws(' ',n.title,n.notes,n.location,n.category)),q) > 0
      order by n.starts_on desc,n.id limit 12) r), '[]'::jsonb),
    'projects', coalesce((select jsonb_agg(r) from (select n.id,n.title,n.code from public.workspace_projects n, term
      where n.archived_at is null and strpos(lower(concat_ws(' ',n.title,n.code,n.category,n.objectives)),q) > 0
      order by n.fiscal_year desc,n.id limit 12) r), '[]'::jsonb),
    'tasks', coalesce((select jsonb_agg(r) from (select n.id,n.title,n.due_on from public.workspace_tasks n, term
      where n.archived_at is null and strpos(lower(concat_ws(' ',n.title,n.notes)),q) > 0
      order by n.due_on asc nulls last,n.id limit 12) r), '[]'::jsonb)
  );
$$;
revoke execute on function public.workspace_search_private(text) from public, anon, service_role;
grant execute on function public.workspace_search_private(text) to authenticated;

create function public.workspace_search_group(needle text)
returns table(id text,title text,start_date date,matched_file text) language sql stable set search_path = '' as $$
  with term as (select lower(btrim(needle)) as q where char_length(btrim(needle)) between 2 and 120)
  select c.id,c.title,c.start_date,files.name
  from public.calendar_tasks c cross join term
  left join lateral (
    select item->>'name' as name
    from jsonb_array_elements(case when jsonb_typeof(c.attachments) = 'array' then c.attachments else '[]'::jsonb end) item
    where strpos(lower(item->>'name'),q) > 0 order by item->>'name' limit 1
  ) files on true
  where files.name is not null or strpos(lower(concat_ws(' ',c.title,c.description,c.location)),q) > 0
  order by c.start_date desc,c.id limit 12;
$$;
revoke execute on function public.workspace_search_group(text) from public, anon, authenticated;
grant execute on function public.workspace_search_group(text) to service_role;

create table public.workspace_notification_preferences (
  owner_id uuid primary key default workspace_auth_internal.current_person_id() references public.workspace_people on delete cascade,
  daily boolean not null default true,
  weekly boolean not null default true,
  deadline boolean not null default true,
  overdue boolean not null default true,
  event boolean not null default true,
  project boolean not null default true,
  digest_hour integer not null default 8 check (digest_hour between 0 and 23),
  event_lead integer not null default 30 check (event_lead between 0 and 1440),
  business_days boolean not null default false,
  quiet_start time(0),
  quiet_end time(0),
  check ((quiet_start is null) = (quiet_end is null))
);
create table public.workspace_notifications (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.workspace_people on delete cascade,
  kind text not null check (kind in ('daily','weekly','deadline','overdue','event','project','test')),
  title text not null,
  summary text not null default '',
  target_id uuid,
  target_day date,
  dedupe text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  snoozed_until timestamptz,
  deleted_at timestamptz,
  unique (owner_id,dedupe)
);
create index workspace_notifications_list on public.workspace_notifications(owner_id,created_at desc,id)
  where deleted_at is null;
alter table public.workspace_notifications enable row level security;
alter table public.workspace_notification_preferences enable row level security;
revoke all on public.workspace_notifications,public.workspace_notification_preferences from public,anon,authenticated;
grant select on public.workspace_notifications to authenticated;
grant update (read_at,snoozed_until,deleted_at) on public.workspace_notifications to authenticated;
grant insert (owner_id,kind,title,summary,target_id,target_day,dedupe) on public.workspace_notifications to service_role;
grant select (owner_id,dedupe) on public.workspace_notifications to service_role;
grant select on public.workspace_notification_preferences to authenticated;
grant insert (daily,weekly,deadline,overdue,event,project,digest_hour,event_lead,business_days,quiet_start,quiet_end)
  on public.workspace_notification_preferences to authenticated;
grant update (daily,weekly,deadline,overdue,event,project,digest_hour,event_lead,business_days,quiet_start,quiet_end)
  on public.workspace_notification_preferences to authenticated;
create policy workspace_preference_owner on public.workspace_notification_preferences for all to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()))
  with check (owner_id = (select workspace_auth_internal.current_person_id()));
create policy workspace_notify_read on public.workspace_notifications for select to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()));
create policy workspace_notify_change on public.workspace_notifications for update to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()) and deleted_at is null)
  with check (owner_id = (select workspace_auth_internal.current_person_id()));

create function workspace_auth_internal.build_notifications(clock_at timestamptz default now())
returns void language sql set search_path = '' as $$
  with local_clock as (
    select clock_at at time zone 'Asia/Bangkok' as local_now
  ), workers as (
    select p.id as worker,c.local_now,c.local_now::date as d,
      coalesce(f.daily,true) as daily,coalesce(f.weekly,true) as weekly,coalesce(f.deadline,true) as deadline,
      coalesce(f.overdue,true) as overdue,coalesce(f.event,true) as event,coalesce(f.project,true) as project,
      coalesce(f.event_lead,30) as event_lead,
      extract(hour from c.local_now) >= coalesce(f.digest_hour,8) as digest_ready,
      extract(isodow from c.local_now) <= 5 and h.holiday_on is null as work_day
    from public.workspace_people p cross join local_clock c
    left join public.workspace_notification_preferences f on f.owner_id = p.id
    left join public.workspace_holidays h on h.holiday_on = c.local_now::date
    where p.enabled and p.user_id is not null
      and (not coalesce(f.business_days,false) or (extract(isodow from c.local_now) <= 5 and h.holiday_on is null))
      and (f.quiet_start is null or f.quiet_start = f.quiet_end or not case
        when f.quiet_start < f.quiet_end then c.local_now::time >= f.quiet_start and c.local_now::time < f.quiet_end
        else c.local_now::time >= f.quiet_start or c.local_now::time < f.quiet_end end)
  ), task_reminders as (
    select w.worker, case when t.due_on < w.d then 'overdue' else 'deadline' end as kind,
      case when t.due_on < w.d then 'งานเกินกำหนด' when t.due_on = w.d then 'งานครบกำหนดวันนี้'
        else 'งานใกล้ครบกำหนด' end as title, t.title as summary, t.id as target_id, t.due_on as target_day,
      'task:' || t.id || ':' || t.due_on || ':' || w.d as dedupe
    from workers w join public.workspace_tasks t on t.owner_id = w.worker
    where w.digest_ready and t.archived_at is null and t.status not in ('done','cancelled') and (
      (w.deadline and t.due_on - w.d in (0,1,3,7)) or (w.overdue and w.work_day and t.due_on < w.d)
    )
  ), event_reminders as (
    select w.worker,'event','นัดหมายใกล้เริ่ม',e.title,e.id,e.occurrence_start,
      'event:' || e.id || ':' || e.occurrence_start || ':' || coalesce(e.start_time::text,'all_day')
    from local_clock c cross join lateral public.workspace_event_occurrences(c.local_now::date,c.local_now::date + 1) e
    join public.workspace_events owner on owner.id = e.id
    join workers w on w.worker = owner.owner_id
    where w.event and e.occurrence_start + coalesce(e.start_time,time '08:00')
      between w.local_now - interval '1 minute' and w.local_now + make_interval(mins => w.event_lead)
  ), project_reminders as (
    select w.worker,'project','โครงการใกล้สิ้นสุด',p.title,p.id,p.ends_on,'project:' || p.id || ':' || p.ends_on
    from workers w join public.workspace_projects p on p.owner_id = w.worker
    where w.project and w.digest_ready and p.ends_on - w.d = 15 and p.archived_at is null and not p.is_template
      and p.status not in ('done','cancelled')
  ), digest as (
    select w.worker,kind,title,'' as summary,null::uuid,w.d,kind || ':' || w.d
    from workers w cross join (values ('daily','สรุปภารกิจประจำวัน'),('weekly','สรุปภารกิจประจำสัปดาห์')) modes(kind,title)
    where w.digest_ready and (case when kind = 'daily' then w.daily else w.weekly and extract(isodow from w.d) = 1 end)
  )
  insert into public.workspace_notifications(owner_id,kind,title,summary,target_id,target_day,dedupe)
  select * from task_reminders
  union all select * from event_reminders
  union all select * from project_reminders
  union all select * from digest
  on conflict (owner_id,dedupe) do nothing;
$$;
revoke execute on function workspace_auth_internal.build_notifications(timestamptz) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('workspace-in-app-reminders', '*/5 * * * *',
      'select workspace_auth_internal.build_notifications()');
  end if;
end;
$$;
