create table public.workspace_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default workspace_auth_internal.current_person_id()
    references public.workspace_people on delete restrict,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  notes text not null default '' check (char_length(notes) <= 3000),
  location text not null default '' check (char_length(location) <= 300),
  category text not null default '' check (char_length(category) <= 80),
  starts_on date not null,
  ends_on date not null,
  start_time time(0),
  end_time time(0),
  repeat_rule text not null default 'none' check (repeat_rule in ('none','daily','weekly','monthly','yearly')),
  repeat_until date,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  check (ends_on between starts_on and starts_on + 90),
  check ((start_time is null and end_time is null) or
    (start_time is not null and end_time is not null and
      (ends_on > starts_on or end_time > start_time))),
  check (repeat_rule = 'none' or ends_on = starts_on),
  check (repeat_until is null or (repeat_rule <> 'none' and repeat_until >= starts_on))
);
create index workspace_events_owner_dates on public.workspace_events (owner_id, starts_on, ends_on)
  where archived_at is null;

alter table public.workspace_events enable row level security;
revoke all on public.workspace_events from public, anon, authenticated;
grant select on public.workspace_events to authenticated;
grant insert (id,title,notes,location,category,starts_on,ends_on,start_time,end_time,repeat_rule,repeat_until)
  on public.workspace_events to authenticated;
grant update (title,notes,location,category,starts_on,ends_on,start_time,end_time,repeat_rule,repeat_until,archived_at)
  on public.workspace_events to authenticated;
create policy workspace_events_select on public.workspace_events for select to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()));
create policy workspace_events_insert on public.workspace_events for insert to authenticated
  with check (owner_id = (select workspace_auth_internal.current_person_id()));
create policy workspace_events_update on public.workspace_events for update to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()) and archived_at is null)
  with check (owner_id = (select workspace_auth_internal.current_person_id()));

create function public.workspace_event_occurrences(from_day date, to_day date)
returns table(
  id uuid, title text, notes text, location text, category text,
  starts_on date, ends_on date, start_time time, end_time time,
  repeat_rule text, repeat_until date, occurrence_start date, occurrence_end date
) language sql stable set search_path = '' as $$
  with days as (
    select from_day + n as day
    from generate_series(0, case when to_day - from_day between 0 and 46 then to_day - from_day else -1 end) n
  ), occurrences as (
    select e.id, e.title, e.notes, e.location, e.category, e.starts_on, e.ends_on, e.start_time, e.end_time,
      e.repeat_rule, e.repeat_until, e.starts_on as occurrence_start, e.ends_on as occurrence_end
    from public.workspace_events e
    where e.archived_at is null and to_day - from_day between 0 and 46 and e.repeat_rule = 'none'
      and e.starts_on <= to_day and e.ends_on >= from_day
    union all
    select e.id, e.title, e.notes, e.location, e.category, e.starts_on, e.ends_on, e.start_time, e.end_time,
      e.repeat_rule, e.repeat_until, d.day, d.day
    from public.workspace_events e join days d on d.day >= e.starts_on
      and (e.repeat_until is null or d.day <= e.repeat_until)
    where e.archived_at is null and e.starts_on <= to_day and e.repeat_rule <> 'none'
      and case e.repeat_rule
        when 'daily' then true
        when 'weekly' then mod(d.day - e.starts_on, 7) = 0
        when 'monthly' then extract(day from d.day) = extract(day from e.starts_on)
        when 'yearly' then extract(day from d.day) = extract(day from e.starts_on)
          and extract(month from d.day) = extract(month from e.starts_on)
        else false
      end
  )
  select * from occurrences order by occurrence_start, start_time nulls first, id limit 501;
$$;
revoke execute on function public.workspace_event_occurrences(date,date) from public, anon, service_role;
grant execute on function public.workspace_event_occurrences(date,date) to authenticated;

create unique index workspace_tasks_owner_id_key on public.workspace_tasks (owner_id, id);

create table public.workspace_daily_plan (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default workspace_auth_internal.current_person_id()
    references public.workspace_people on delete restrict,
  planned_on date not null,
  task_id uuid,
  title text not null default '' check (char_length(title) <= 200),
  start_time time(0),
  minutes integer check (minutes between 1 and 1440),
  done boolean not null default false,
  position bigint not null default floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
  created_at timestamptz not null default now(),
  unique (owner_id, planned_on, task_id),
  foreign key (owner_id, task_id) references public.workspace_tasks (owner_id, id) on delete cascade,
  check ((task_id is null and char_length(btrim(title)) > 0) or (task_id is not null and title = '')),
  check (start_time is null or minutes is null or extract(epoch from start_time) / 60 + minutes <= 1440)
);
create index workspace_plan_owner_date_position on public.workspace_daily_plan (owner_id, planned_on, position, id);

alter table public.workspace_daily_plan enable row level security;
revoke all on public.workspace_daily_plan from public, anon, authenticated;
grant select, delete on public.workspace_daily_plan to authenticated;
grant insert (id,planned_on,task_id,title,start_time,minutes) on public.workspace_daily_plan to authenticated;
grant update (planned_on,title,start_time,minutes,done,position) on public.workspace_daily_plan to authenticated;
create policy workspace_plan_owner on public.workspace_daily_plan for all to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()))
  with check (owner_id = (select workspace_auth_internal.current_person_id()));

create function public.workspace_reorder_day(plan_day date, ordered_ids uuid[])
returns boolean language plpgsql set search_path = '' as $$
declare
  ids uuid[];
begin
  if (select workspace_auth_internal.current_person_id()) is null then return false; end if;
  if coalesce(cardinality(ordered_ids),0) not between 1 and 100 then return false; end if;
  select array_agg(r.id order by r.id) into ids from (
    select id from public.workspace_daily_plan where planned_on = plan_day order by id for update
  ) r;
  if ids is distinct from (select array_agg(item order by item) from unnest(ordered_ids) item) then
    return false;
  end if;
  update public.workspace_daily_plan p set position = sorted.rank
    from unnest(ordered_ids) with ordinality sorted(id,rank)
    where p.id = sorted.id and p.planned_on = plan_day;
  return true;
end;
$$;
revoke execute on function public.workspace_reorder_day(date,uuid[]) from public, anon, service_role;
grant execute on function public.workspace_reorder_day(date,uuid[]) to authenticated;

create function public.workspace_group_calendar(person uuid, from_day date, to_day date, include_team boolean)
returns table (id text, title text, start_date date, end_date date, start_time time, end_time time, location text)
language sql stable set search_path = '' as $$
  with names as (
    select distinct p.id, name, name = p.display_name as canonical,
      btrim(regexp_replace(regexp_replace(name, '^\s*\([^)]*\)\s*', ''), '\s+', ' ', 'g')) as normalized
    from public.workspace_people p cross join lateral unnest(p.aliases || p.display_name) name
  ), matching as (
    select t.id, t.title, t.start_date, coalesce(t.end_date, t.start_date) as end_date,
      t.start_time, t.end_time, t.location
    from public.calendar_tasks t
    where to_day - from_day between 0 and 46 and t.start_date <= to_day
      and coalesce(t.end_date, t.start_date) >= from_day and (include_team or exists (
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
      ))
  )
  select * from matching order by start_date, start_time, id limit 501;
$$;
revoke execute on function public.workspace_group_calendar(uuid,date,date,boolean) from public, anon, authenticated;
grant execute on function public.workspace_group_calendar(uuid,date,date,boolean) to service_role;

create table public.workspace_holidays (
  holiday_on date primary key,
  title text not null check (char_length(btrim(title)) between 1 and 120)
);
alter table public.workspace_holidays enable row level security;
revoke all on public.workspace_holidays from public, anon, authenticated;
grant select on public.workspace_holidays to authenticated;
grant select, insert, update, delete on public.workspace_holidays to service_role;
create policy workspace_holidays_staff_read on public.workspace_holidays for select to authenticated
  using ((select workspace_auth_internal.current_person_id()) is not null);
