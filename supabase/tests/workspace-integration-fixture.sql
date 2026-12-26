create table public.calendar_settings (key text primary key, value jsonb not null);
insert into public.calendar_settings values
  ('responsible_people', '[{"name":"Staff Admin"},{"name":"Staff Member"},{"name":"กลุ่ม กพส."}]');

create table public.calendar_tasks (
  id text primary key,
  title text not null,
  description text not null default '',
  start_date date not null,
  end_date date not null,
  start_time time not null,
  end_time time not null,
  task_type text not null,
  owners jsonb not null,
  location text not null default '',
  attachments jsonb not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  calendar_event_id text not null default ''
);
alter table public.calendar_tasks enable row level security;
grant select on public.calendar_tasks to anon;
grant all on public.calendar_tasks, public.calendar_settings to service_role;
create policy public_calendar_read on public.calendar_tasks for select to anon using (true);

insert into storage.buckets (id, name, public, file_size_limit)
values ('calendar-attachments', 'calendar-attachments', true, 5242880);
