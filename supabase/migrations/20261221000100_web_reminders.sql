-- Keep the existing array format. A single null element disables reminders.
alter table public.calendar_settings
  drop constraint calendar_settings_allowed_key,
  add constraint calendar_settings_allowed_key
    check (key in ('responsible_people', 'task_types', 'web_reminder'));
