alter table public.workspace_tasks add column completed_at timestamptz;
create function workspace_auth_internal.track_task_completion()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then
    new.completed_at := clock_timestamp();
  elsif new.status <> 'done' then
    new.completed_at := null;
  end if;
  return new;
end;
$$;
revoke execute on function workspace_auth_internal.track_task_completion() from public, anon, authenticated;
create trigger workspace_task_completion before insert or update of status on public.workspace_tasks
for each row execute function workspace_auth_internal.track_task_completion();

create table public.workspace_team_tasks (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references public.workspace_people on delete restrict,
  project_id uuid references public.workspace_projects on delete set null,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  details text not null default '' check (char_length(details) <= 4000),
  due_on date,
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  status text not null default 'todo' check (status in ('todo','doing','review','done','on_hold','cancelled')),
  progress integer not null default 0 check (progress between 0 and 100),
  private_result text not null default '' check (char_length(private_result) <= 4000),
  completed_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index workspace_team_tasks_due on public.workspace_team_tasks(due_on,created_at desc,id) where archived_at is null;
create table public.workspace_team_assignees (
  task_id uuid not null references public.workspace_team_tasks on delete cascade,
  person_id uuid not null references public.workspace_people on delete restrict,
  primary key (task_id,person_id)
);
create index workspace_team_assignees_person on public.workspace_team_assignees(person_id,task_id);
create table public.workspace_team_updates (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.workspace_team_tasks on delete cascade,
  actor_id uuid not null references public.workspace_people on delete restrict,
  event text not null check (event in ('assigned','edited','progress','submitted','approved','returned','comment','archived')),
  message text not null default '' check (char_length(message) <= 4000),
  created_at timestamptz not null default now()
);
create index workspace_team_updates_task_date on public.workspace_team_updates(task_id,created_at desc,id);
alter table public.workspace_team_tasks enable row level security;
alter table public.workspace_team_assignees enable row level security;
alter table public.workspace_team_updates enable row level security;
revoke all on public.workspace_team_tasks,public.workspace_team_assignees,public.workspace_team_updates from public,anon,authenticated;
grant select on public.workspace_team_tasks,public.workspace_team_assignees,public.workspace_team_updates to authenticated;
grant all on public.workspace_team_tasks,public.workspace_team_assignees,public.workspace_team_updates to service_role;

create function workspace_auth_internal.can_manage_team()
returns boolean language sql stable set search_path = '' as $$
  select exists(select 1 from public.workspace_people p
    where p.id = (select workspace_auth_internal.current_person_id()) and p.role in ('manager','admin'));
$$;
revoke execute on function workspace_auth_internal.can_manage_team() from public, anon;
grant execute on function workspace_auth_internal.can_manage_team() to authenticated;
create policy workspace_team_assignment_read on public.workspace_team_assignees for select to authenticated
  using (person_id = (select workspace_auth_internal.current_person_id()) or (select workspace_auth_internal.can_manage_team()));
create policy workspace_team_task_read on public.workspace_team_tasks for select to authenticated
  using (archived_at is null and ((select workspace_auth_internal.can_manage_team()) or exists (
    select 1 from public.workspace_team_assignees a where a.task_id = id
      and a.person_id = (select workspace_auth_internal.current_person_id())
  )));
create policy workspace_team_updates_read on public.workspace_team_updates for select to authenticated
  using (exists (select 1 from public.workspace_team_tasks t where t.id = task_id));

alter table public.workspace_notifications drop constraint workspace_notifications_kind_check;
alter table public.workspace_notifications add constraint workspace_notifications_kind_check
  check (kind in ('daily','weekly','deadline','overdue','event','project','test','assigned'));

create function public.workspace_team_change(actor uuid, target uuid, operation text, payload jsonb)
returns boolean language plpgsql set search_path = '' as $$
declare
  person_role text;
  manager boolean;
  current_task public.workspace_team_tasks%rowtype;
  old_assignees uuid[];
  assignees uuid[];
  assignment uuid;
  event_name text := operation;
  event_message text := coalesce(payload->>'message','');
  event_id uuid;
  can_work boolean;
begin
  select role into person_role from public.workspace_people
    where id = actor and enabled and user_id is not null;
  if not found then return false; end if;
  manager := person_role in ('admin','manager');
  if operation not in ('create','edit','progress','submitted','approved','returned','comment','archived') then return false; end if;
  if operation <> 'create' then
    select * into current_task from public.workspace_team_tasks where id = target and archived_at is null for update;
    if not found then return false; end if;
    select coalesce(array_agg(person_id),'{}'::uuid[]) into old_assignees
      from public.workspace_team_assignees where task_id = target;
    can_work := actor = any(old_assignees);
    if not manager and not can_work then return false; end if;
  end if;
  if operation in ('create','edit','approved','returned','archived') and not manager then return false; end if;
  if operation in ('create','edit') then
    select array_agg(distinct value::uuid) into assignees from jsonb_array_elements_text(payload->'assignees');
    if cardinality(assignees) is null or cardinality(assignees) not between 1 and 50
      or exists (select 1 from unnest(assignees) wanted where not exists (
        select 1 from public.workspace_people p where p.id = wanted and p.enabled
      )) then return false; end if;
    if operation = 'create' then
      insert into public.workspace_team_tasks(id,creator_id,title,details,due_on,priority,project_id)
      values(target,actor,payload->>'title',coalesce(payload->>'details',''),(payload->>'due_on')::date,
        payload->>'priority',(payload->>'project_id')::uuid);
      event_name := 'assigned';
    else
      update public.workspace_team_tasks set title = payload->>'title', details = coalesce(payload->>'details',''),
        due_on = (payload->>'due_on')::date, priority = payload->>'priority',
        project_id = (payload->>'project_id')::uuid, updated_at = clock_timestamp() where id = target;
      delete from public.workspace_team_assignees a where a.task_id = target and not (a.person_id = any(assignees));
      event_name := 'edited';
    end if;
    foreach assignment in array assignees loop
      insert into public.workspace_team_assignees(task_id,person_id) values (target,assignment) on conflict do nothing;
    end loop;
  elsif operation = 'progress' then
    if current_task.status not in ('todo','doing','on_hold') then return false; end if;
    update public.workspace_team_tasks set progress = (payload->>'progress')::integer, status = 'doing',
      private_result = coalesce(payload->>'result',''), updated_at = clock_timestamp() where id = target;
  elsif operation = 'submitted' then
    if current_task.status not in ('todo','doing','on_hold') then return false; end if;
    update public.workspace_team_tasks set progress = (payload->>'progress')::integer, status = 'review',
      private_result = coalesce(payload->>'result',''), updated_at = clock_timestamp() where id = target;
  elsif operation = 'approved' then
    if current_task.status <> 'review' then return false; end if;
    update public.workspace_team_tasks set status = 'done', progress = 100,
      completed_at = clock_timestamp(), updated_at = clock_timestamp() where id = target;
  elsif operation = 'returned' then
    if current_task.status <> 'review' or btrim(event_message) = '' then return false; end if;
    update public.workspace_team_tasks set status = 'doing', updated_at = clock_timestamp() where id = target;
  elsif operation = 'archived' then
    update public.workspace_team_tasks set archived_at = clock_timestamp() where id = target;
  elsif btrim(event_message) = '' then return false;
  end if;
  insert into public.workspace_team_updates (task_id,actor_id,event,message)
    values(target,actor,event_name,event_message) returning id into event_id;
  if event_name in ('assigned','edited','approved','returned') then
    insert into public.workspace_notifications (owner_id,kind,title,summary,target_id,dedupe)
    select a.person_id,'assigned',case event_name when 'assigned' then 'ได้รับมอบหมายงานใหม่'
        when 'approved' then 'ตรวจรับงานแล้ว' when 'returned' then 'ส่งงานกลับให้แก้ไข'
        else 'งานที่ได้รับมอบหมายมีการเปลี่ยนแปลง' end,'',target,'team:' || event_id
    from public.workspace_team_assignees a join public.workspace_people p on p.id = a.person_id
    where a.task_id = target and p.enabled and p.user_id is not null
    on conflict(owner_id,dedupe) do nothing;
  end if;
  return true;
end;
$$;
revoke execute on function public.workspace_team_change(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.workspace_team_change(uuid,uuid,text,jsonb) to service_role;

create function public.workspace_team_workload()
returns table(person_id uuid, total bigint, open_count bigint, review bigint, overdue bigint, done bigint)
language sql stable set search_path = '' as $$
  select a.person_id,count(*),count(*) filter (where t.status not in ('done','cancelled')),
    count(*) filter (where t.status = 'review'),
    count(*) filter (where t.status not in ('done','cancelled') and t.due_on < (now() at time zone 'Asia/Bangkok')::date),
    count(*) filter (where t.status = 'done')
  from public.workspace_team_assignees a join public.workspace_team_tasks t on t.id = a.task_id
  where (select workspace_auth_internal.can_manage_team()) group by a.person_id order by count(*) desc,a.person_id;
$$;
revoke execute on function public.workspace_team_workload() from public,anon,service_role;
grant execute on function public.workspace_team_workload() to authenticated;

create function public.workspace_personal_report(from_day date, to_day date)
returns jsonb language sql stable set search_path = '' as $$
  with me as (select workspace_auth_internal.current_person_id() as id),
  my_tasks as (
    select t.title,t.status,t.due_on,(t.created_at at time zone 'Asia/Bangkok')::date as created,
      (t.completed_at at time zone 'Asia/Bangkok')::date as completed,'personal' as source
    from public.workspace_tasks t join me on t.owner_id = me.id where t.archived_at is null
    union all
    select t.title,t.status,t.due_on,(t.created_at at time zone 'Asia/Bangkok')::date,
      (t.completed_at at time zone 'Asia/Bangkok')::date,'assigned'
    from public.workspace_team_tasks t join public.workspace_team_assignees a on a.task_id = t.id join me on a.person_id = me.id
    where t.archived_at is null
  ), cohort as (
    select * from my_tasks where to_day - from_day between 0 and 370 and (
      created between from_day and to_day or due_on between from_day and to_day or completed between from_day and to_day
    )
  ), projects as (
    select p.id,p.title,p.budget,public.workspace_project_totals(p.id) as totals
    from public.workspace_projects p join me on p.owner_id = me.id
    where p.archived_at is null and not p.is_template and p.starts_on <= to_day and p.ends_on >= from_day
  )
  select jsonb_build_object(
    'total', count(*), 'assigned', count(*) filter (where source = 'assigned'),
    'open', count(*) filter (where status not in ('done','cancelled')),
    'done', count(*) filter (where status = 'done'),
    'cancelled', count(*) filter (where status = 'cancelled'),
    'overdue', count(*) filter (where status not in ('done','cancelled') and due_on < least(to_day + 1,(now() at time zone 'Asia/Bangkok')::date)),
    'with_deadline', count(*) filter (where due_on is not null and completed between from_day and to_day),
    'on_time', count(*) filter (where completed <= due_on and completed between from_day and to_day),
    'average_days', round(avg(greatest(0,completed - created)) filter (where completed between from_day and to_day),1),
    'daily', coalesce((select jsonb_agg(r order by r.day) from (
      select c.completed as day,count(*) as count from cohort c where c.completed between from_day and to_day group by c.completed
    ) r),'[]'::jsonb),
    'projects', coalesce((select jsonb_agg(p order by p.title) from projects p),'[]'::jsonb),
    'kpis', (select count(*) from public.workspace_project_kpis k join projects p on p.id = k.project_id),
    'kpis_achieved', (select count(*) from public.workspace_project_kpis k join projects p on p.id = k.project_id where k.achieved)
  ) from cohort;
$$;
revoke execute on function public.workspace_personal_report(date,date) from public,anon,service_role;
grant execute on function public.workspace_personal_report(date,date) to authenticated;

create function public.workspace_group_report(person uuid, from_day date, to_day date)
returns bigint language sql stable set search_path = '' as $$
  select count(distinct g.id) from generate_series(0,
    case when to_day - from_day between 0 and 370 then (to_day - from_day) / 40 else -1 end) n
  cross join lateral public.workspace_group_calendar(person,from_day + n * 40,least(to_day,from_day + n * 40 + 39),false) g;
$$;
revoke execute on function public.workspace_group_report(uuid,date,date) from public,anon,authenticated;
grant execute on function public.workspace_group_report(uuid,date,date) to service_role;
