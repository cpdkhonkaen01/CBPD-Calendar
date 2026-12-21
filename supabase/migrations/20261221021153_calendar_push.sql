create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table public.calendar_push_config (
  singleton boolean primary key default true check (singleton),
  vapid jsonb, ticket uuid, issued_at timestamptz
);
insert into public.calendar_push_config default values;

create table public.calendar_push_devices (
  id uuid primary key default gen_random_uuid(),
  endpoint text not null check (length(endpoint) <= 1800),
  fingerprint text unique not null,
  keys jsonb not null,
  last_test timestamptz, created_at timestamptz default now() not null
);

create table public.calendar_push_log (
  id bigint generated always as identity primary key,
  device_id uuid not null, task_id text not null, starts_at timestamptz not null,
  title text not null, attempted_at timestamptz not null default now(),
  attempts integer not null default 1, status text not null default 'sending',
  unique (device_id,task_id,starts_at)
);
create index calendar_push_recent on public.calendar_push_log (attempted_at desc);

alter table public.calendar_push_config enable row level security;
alter table public.calendar_push_devices enable row level security;
alter table public.calendar_push_log enable row level security;
revoke all on public.calendar_push_config,public.calendar_push_devices,public.calendar_push_log from public,anon,authenticated;
grant select,insert,update,delete on public.calendar_push_config,public.calendar_push_devices,public.calendar_push_log to service_role;

-- Use current tasks on each run so changes and cancellations take effect immediately.
create view public.calendar_push_due with (security_invoker=true) as
select d.id device_id, t.id task_id, t.title, t.location,
       s.starts_at, d.endpoint,d.keys
from public.calendar_tasks t
cross join public.calendar_push_devices d
cross join lateral (select (t.start_date+t.start_time) at time zone 'Asia/Bangkok' as starts_at) s
join public.calendar_settings c on c.key='web_reminder'
left join public.calendar_push_log l on l.device_id=d.id and l.task_id=t.id and l.starts_at=s.starts_at
where t.start_date between (now() at time zone 'Asia/Bangkok')::date and (now() at time zone 'Asia/Bangkok')::date + 1
and not (t.start_time=time '00:00' and t.end_time=time '23:59')
and now() >= s.starts_at - make_interval(mins=>case when c.key='web_reminder' then (c.value->>0)::int end)
and now() < s.starts_at + interval '1 minute'
and (l.id is null or (l.attempts<3 and
  (l.status='retry' or (l.status='sending' and l.attempted_at<now()-interval '2 minutes'))));
revoke all on public.calendar_push_due from public,anon,authenticated;
grant select on public.calendar_push_due to service_role;

-- Consume a short-lived scheduler ticket and claim a bounded batch atomically.
create function public.calendar_push_claim(p_ticket uuid)
returns table (log_id bigint, device_id uuid, task_id text, title text, location text,
 starts_at timestamptz, endpoint text, keys jsonb, attempts integer)
language sql set search_path='' as $$
  with authorized as (
    update public.calendar_push_config set ticket=null
    where ticket=p_ticket and issued_at>now()-interval '90 seconds' returning singleton
  ), due as materialized (
    select q.* from public.calendar_push_due q, authorized
    order by q.starts_at,q.device_id limit 100
  ), claimed as (
    insert into public.calendar_push_log as l (device_id,task_id,title,starts_at)
    select q.device_id,q.task_id,q.title,q.starts_at from due q
    on conflict (device_id,task_id,starts_at) do update
      set status='sending',attempts=l.attempts+1,attempted_at=now(),title=excluded.title
      where l.attempts<3 and (l.status='retry' or
        (l.status='sending' and l.attempted_at<now()-interval '2 minutes'))
    returning l.*
  )
  select l.id,q.device_id,q.task_id,q.title,q.location,q.starts_at,q.endpoint,q.keys,l.attempts
  from claimed l join due q using(device_id,task_id,starts_at)
$$;
revoke all on function public.calendar_push_claim(uuid) from public,anon,authenticated;
grant execute on function public.calendar_push_claim(uuid) to service_role;

-- No static credentials in the job text or HTTP queue.
select cron.schedule('calendar-push-minute','* * * * *', $job$
do $run$
declare token uuid;
begin
  if exists (select 1 from public.calendar_push_due) then
    update public.calendar_push_config set ticket=gen_random_uuid(),issued_at=now()
      returning ticket into token;
    perform net.http_post(
      url:='https://laemdvxpjyhbayexpjpy.supabase.co/functions/v1/calendar-push',
      headers:='{"Content-Type":"application/json"}'::jsonb,
      body:=jsonb_build_object('action','dispatch','ticket',token),
      timeout_milliseconds:=50000);
  end if;
end $run$;
$job$);
select cron.schedule('calendar-push-cleanup','17 20 * * *',
  $$delete from public.calendar_push_log where attempted_at < now()-interval '30 days'$$);
