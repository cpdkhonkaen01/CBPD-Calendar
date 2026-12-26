create table public.workspace_projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default workspace_auth_internal.current_person_id() references public.workspace_people on delete restrict,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  code text not null default '' check (char_length(code) <= 50),
  fiscal_year integer not null check (fiscal_year between 2400 and 2700),
  category text not null default '' check (char_length(category) <= 100),
  rationale text not null default '' check (char_length(rationale) <= 6000),
  objectives text not null default '' check (char_length(objectives) <= 6000),
  targets text not null default '' check (char_length(targets) <= 2000),
  obstacles text not null default '' check (char_length(obstacles) <= 4000),
  recommendations text not null default '' check (char_length(recommendations) <= 4000),
  starts_on date not null,
  ends_on date not null check (ends_on >= starts_on),
  budget numeric(14,2) not null default 0 check (budget between 0 and 999999999999.99),
  budget_plan text not null default '' check (char_length(budget_plan) <= 4000),
  progress integer not null default 0 check (progress between 0 and 100),
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  status text not null default 'todo' check (status in ('todo','doing','review','done','on_hold','cancelled')),
  visibility text not null default 'private' check (visibility in ('private','shared','team')),
  is_template boolean not null default false,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id)
);
create index workspace_projects_owner_year on public.workspace_projects (owner_id, fiscal_year desc, id) where archived_at is null;
create unique index workspace_project_code_year on public.workspace_projects (owner_id, fiscal_year, lower(code))
  where code <> '' and archived_at is null and not is_template;

create table public.workspace_project_members (
  project_id uuid not null,
  owner_id uuid not null default workspace_auth_internal.current_person_id(),
  person_id uuid not null references public.workspace_people on delete restrict,
  primary key (project_id, person_id),
  foreign key (project_id, owner_id) references public.workspace_projects(id,owner_id) on delete cascade,
  check (person_id <> owner_id)
);
create index workspace_project_members_person on public.workspace_project_members (person_id, project_id);

create table public.workspace_milestones (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.workspace_projects on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  details text not null default '' check (char_length(details) <= 3000),
  assignee_id uuid references public.workspace_people on delete restrict,
  starts_on date,
  ends_on date,
  weight numeric(10,2) check (weight > 0 and weight <= 10000),
  progress integer not null default 0 check (progress between 0 and 100),
  status text not null default 'todo' check (status in ('todo','doing','review','done','on_hold','cancelled')),
  checklist jsonb not null default '[]' check (jsonb_typeof(checklist) = 'array' and jsonb_array_length(checklist) <= 100),
  check ((starts_on is null and ends_on is null) or (starts_on is not null and ends_on >= starts_on and ends_on is not null))
);
create index workspace_milestones_project on public.workspace_milestones (project_id, starts_on, id);
create index workspace_milestones_calendar on public.workspace_milestones (assignee_id, starts_on, ends_on) where starts_on is not null;

create table public.workspace_project_expenses (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.workspace_projects on delete cascade,
  paid_on date not null,
  category text not null default '' check (char_length(category) <= 100),
  details text not null check (char_length(btrim(details)) between 1 and 1000),
  amount numeric(14,2) not null check (amount between 0.01 and 999999999999.99),
  reference text not null default '' check (char_length(reference) <= 400)
);
create index workspace_project_expenses_project on public.workspace_project_expenses (project_id, paid_on, id);

create table public.workspace_project_kpis (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.workspace_projects on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  kind text not null check (kind in ('quantitative','qualitative')),
  unit text not null default '' check (char_length(unit) <= 80),
  target_value numeric(14,2),
  actual_value numeric(14,2),
  target_text text not null default '' check (char_length(target_text) <= 1200),
  actual_text text not null default '' check (char_length(actual_text) <= 1200),
  reference text not null default '' check (char_length(reference) <= 400),
  achieved boolean,
  check ((kind = 'quantitative' and target_value is not null and target_value > 0
    and (actual_value is null or actual_value >= 0)) or
    (kind = 'qualitative' and target_value is null and actual_value is null and btrim(target_text) <> ''))
);
create index workspace_project_kpis_project on public.workspace_project_kpis (project_id, id);

alter table public.workspace_projects enable row level security;
alter table public.workspace_project_members enable row level security;
revoke all on public.workspace_projects, public.workspace_project_members from public, anon, authenticated;
grant select on public.workspace_projects, public.workspace_project_members to authenticated;
grant insert (id,title,code,fiscal_year,category,rationale,objectives,targets,obstacles,recommendations,starts_on,ends_on,
  budget,budget_plan,progress,priority,status,visibility,is_template)
  on public.workspace_projects to authenticated;
grant update (title,code,fiscal_year,category,rationale,objectives,targets,obstacles,recommendations,starts_on,ends_on,
  budget,budget_plan,progress,priority,status,visibility,is_template,archived_at)
  on public.workspace_projects to authenticated;
grant insert (project_id,person_id) on public.workspace_project_members to authenticated;
grant delete on public.workspace_project_members to authenticated;

create policy workspace_project_members_read on public.workspace_project_members for select to authenticated
  using ((select workspace_auth_internal.current_person_id()) in (owner_id,person_id));
create policy workspace_project_members_add on public.workspace_project_members for insert to authenticated
  with check (owner_id = (select workspace_auth_internal.current_person_id()) and exists (
    select 1 from public.workspace_projects p where p.id = project_id and p.archived_at is null
      and p.owner_id = (select workspace_auth_internal.current_person_id()) and p.visibility <> 'private' and not p.is_template
  ));
create policy workspace_project_members_remove on public.workspace_project_members for delete to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()));

create policy workspace_project_read on public.workspace_projects for select to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()) or (
    archived_at is null and not is_template and (select workspace_auth_internal.current_person_id()) is not null and (
      visibility = 'team' or (visibility = 'shared' and exists (
        select 1 from public.workspace_project_members m where m.project_id = id
          and m.person_id = (select workspace_auth_internal.current_person_id())
      ))
    )
  ));
create policy workspace_project_add on public.workspace_projects for insert to authenticated
  with check (owner_id = (select workspace_auth_internal.current_person_id()));
create policy workspace_project_update on public.workspace_projects for update to authenticated
  using (owner_id = (select workspace_auth_internal.current_person_id()) and archived_at is null)
  with check (owner_id = (select workspace_auth_internal.current_person_id()));

do $$
declare
  child text;
begin
  foreach child in array array['workspace_milestones','workspace_project_expenses','workspace_project_kpis'] loop
    execute format('alter table public.%I enable row level security', child);
    execute format('revoke all on public.%I from public, anon, authenticated', child);
    execute format('grant select, insert, update, delete on public.%I to authenticated', child);
    execute format('create policy project_child_read on public.%I for select to authenticated using
      (exists (select 1 from public.workspace_projects p where p.id = project_id and p.archived_at is null))', child);
    execute format('create policy project_child_write on public.%I for all to authenticated using
      (exists (select 1 from public.workspace_projects p where p.id = project_id and p.archived_at is null
        and p.owner_id = (select workspace_auth_internal.current_person_id())))
      with check (exists (select 1 from public.workspace_projects p where p.id = project_id and p.archived_at is null
        and p.owner_id = (select workspace_auth_internal.current_person_id())))', child);
  end loop;
end;
$$;

create function workspace_auth_internal.touch_project()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
revoke execute on function workspace_auth_internal.touch_project() from public, anon, authenticated;
create trigger workspace_project_touch before update on public.workspace_projects
for each row execute function workspace_auth_internal.touch_project();

create function public.workspace_project_totals(target uuid)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'spent', coalesce((select sum(amount) from public.workspace_project_expenses where project_id = p.id), 0),
    'progress', coalesce((
      select round(sum(coalesce(weight, 1) * progress) / nullif(sum(coalesce(weight, 1)), 0))
      from public.workspace_milestones where project_id = p.id and status <> 'cancelled'
    ), p.progress)
  )
  from public.workspace_projects p where p.id = target and p.archived_at is null;
$$;
revoke execute on function public.workspace_project_totals(uuid) from public, anon, service_role;
grant execute on function public.workspace_project_totals(uuid) to authenticated;

create function public.workspace_clone_project(source uuid, target uuid, target_title text, next_year integer, template boolean)
returns uuid language plpgsql set search_path = '' as $$
declare
  original public.workspace_projects%rowtype;
  shift_years interval;
begin
  select * into original from public.workspace_projects
  where id = source and archived_at is null and owner_id = (select workspace_auth_internal.current_person_id());
  if not found then return null; end if;
  shift_years := make_interval(years => next_year - original.fiscal_year);
  insert into public.workspace_projects
    (id,title,code,fiscal_year,category,rationale,objectives,targets,starts_on,ends_on,budget,budget_plan,
      priority,is_template)
  values (target,target_title,'',next_year,original.category,original.rationale,original.objectives,original.targets,
    (original.starts_on + shift_years)::date,(original.ends_on + shift_years)::date,original.budget,original.budget_plan,
    original.priority,template);
  insert into public.workspace_milestones (project_id,title,details,starts_on,ends_on,weight,checklist)
  select target,title,details,(starts_on + shift_years)::date,(ends_on + shift_years)::date,weight,
    (select coalesce(jsonb_agg(jsonb_build_object('text', item->>'text', 'done', false) order by seq),'[]'::jsonb)
      from jsonb_array_elements(checklist) with ordinality c(item,seq))
  from public.workspace_milestones where project_id = source;
  insert into public.workspace_project_kpis (project_id,title,kind,unit,target_value,target_text)
  select target,title,kind,unit,target_value,target_text from public.workspace_project_kpis where project_id = source;
  return target;
end;
$$;
revoke execute on function public.workspace_clone_project(uuid,uuid,text,integer,boolean) from public, anon, service_role;
grant execute on function public.workspace_clone_project(uuid,uuid,text,integer,boolean) to authenticated;

create function public.workspace_project_agenda(from_day date, to_day date)
returns table (id uuid, project_id uuid, title text, project_title text, starts_on date, ends_on date)
language sql stable set search_path = '' as $$
  select m.id, p.id, m.title, p.title, m.starts_on, m.ends_on
  from public.workspace_milestones m join public.workspace_projects p on p.id = m.project_id
  where to_day - from_day between 0 and 46 and p.archived_at is null and not p.is_template
    and m.status <> 'cancelled' and m.starts_on <= to_day and m.ends_on >= from_day
    and (select workspace_auth_internal.current_person_id()) = coalesce(m.assignee_id,p.owner_id)
  order by m.starts_on, m.id limit 501;
$$;
revoke execute on function public.workspace_project_agenda(date,date) from public, anon, service_role;
grant execute on function public.workspace_project_agenda(date,date) to authenticated;
