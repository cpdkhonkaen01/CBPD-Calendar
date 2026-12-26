import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const { PGlite } = createRequire(import.meta.url)('@electric-sql/pglite');
const db = new PGlite();
const migration = await readFile(new URL('../migrations/20261226043502_workspace_accounts.sql', import.meta.url), 'utf8');
const dashboard = await readFile(new URL('../migrations/20261226045541_workspace_dashboard_tasks.sql', import.meta.url), 'utf8');
const admin = '00000000-0000-4000-8000-000000000001';
const account = '00000000-0000-4000-8000-000000000002';
const session = '00000000-0000-4000-8000-000000000003';
const query = async (sql, values = []) => (await db.query(sql, values)).rows;
const value = async (sql, values = []) => Object.values((await query(sql, values))[0])[0];

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text not null, raw_app_meta_data jsonb default '{}');
    create table auth.sessions(id uuid primary key, user_id uuid not null, not_after timestamptz, created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable
      as $$ select jsonb_build_object('session_id', current_setting('request.jwt.claim.session_id', true)) $$;
    grant usage on schema auth to authenticated, service_role;
    create schema storage;
    create table storage.objects(bucket_id text, name text, metadata jsonb);
    grant usage on schema storage to service_role;
    grant select on storage.objects to service_role;
    create table public.calendar_tasks(
      id text primary key, title text not null, description text default '', start_date date not null,
      end_date date not null, start_time time, end_time time, location text, task_type text, owners jsonb,
      attachments jsonb default '[]', updated_at timestamptz default now()
    );
    grant all on public.calendar_tasks to service_role;
    create table public.calendar_settings(key text primary key, value jsonb);
    insert into public.calendar_settings values ('responsible_people', '[
      {"name":"คุณหนึ่ง","position":"เจ้าหน้าที่"},{"name":"คุณสอง"},{"name":"กลุ่ม กพส."}
    ]');
  `);
  await db.exec(migration);
  await db.exec(dashboard);
  const directory = await query('select * from workspace_people order by display_name');
  assert.equal(directory.length, 2);
  assert.ok(directory.every(person => person.user_id === null));
  const first = directory.find(person => person.display_name === 'คุณหนึ่ง');
  const second = directory.find(person => person.display_name === 'คุณสอง');

  await query('insert into auth.users(id, email) values ($1,$2), ($3,$4)', [
    admin, 'admin@example.test', account, 'member@example.test',
  ]);
  await query("update workspace_people set user_id = $1, role = 'admin' where id = $2", [admin, second.id]);

  await db.exec('set role anon');
  await assert.rejects(query('select * from workspace_people'), /permission denied/);
  await assert.rejects(query("select workspace_claim_code(gen_random_uuid(), 'test')"), /permission denied/);
  await db.exec('reset role');
  await db.exec('set role service_role');
  assert.ok((await query('select * from workspace_login_account($1)', [second.id]))[0].email);
  assert.deepEqual(await query('select * from workspace_auth_account($1)', [first.id]), []);
  assert.equal(await value('select workspace_session_active($1,$2)', [admin, session]), false);
  await assert.rejects(query('select * from auth.users'), /permission denied/);
  await assert.rejects(query('select * from auth.sessions'), /permission denied/);

  assert.equal(await value('select workspace_issue_code($1,$2,$3)', [first.id, admin, 'original']), true);
  assert.equal(await value('select workspace_issue_code($1,$2,$3)', [first.id, admin, 'replacement']), true);
  assert.equal(await value('select workspace_claim_code($1,$2)', [first.id, 'original']), null);
  assert.equal(await value('select workspace_claim_code($1,$2)', [second.id, 'replacement']), null);
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal(await value('select workspace_claim_code($1,$2)', [first.id, 'incorrect']), null);
  }
  assert.equal(await value('select workspace_claim_code($1,$2)', [first.id, 'replacement']), null);
  await value('select workspace_issue_code($1,$2,$3)', [first.id, admin, 'expiring']);
  await query("update workspace_activation_codes set expires_at = now() - interval '1 second'");
  assert.equal(await value('select workspace_claim_code($1,$2)', [first.id, 'expiring']), null);
  await value('select workspace_issue_code($1,$2,$3)', [first.id, admin, 'revoked']);
  assert.equal(await value('select workspace_revoke_code($1,$2)', [first.id, admin]), true);
  assert.equal(await value('select workspace_claim_code($1,$2)', [first.id, 'revoked']), null);
  await value('select workspace_issue_code($1,$2,$3)', [first.id, admin, 'valid']);

  const claims = await Promise.all([
    value('select workspace_claim_code($1,$2)', [first.id, 'valid']),
    value('select workspace_claim_code($1,$2)', [first.id, 'valid']),
  ]);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(await value('select workspace_issue_code($1,$2,$3)', [first.id, admin, 'new']), false);
  assert.equal(await value('select workspace_finish_activation($1,$2,$3)', [first.id, claims.find(Boolean), account]), true);
  assert.equal(await value('select workspace_issue_code($1,$2,$3)', [first.id, admin, 'new']), false);
  await db.exec('reset role');

  await db.exec('set role authenticated');
  await query("select set_config('request.jwt.claim.sub', $1, false)", [account]);
  assert.deepEqual(await query('select id from workspace_people'), [{ id: first.id }]);
  await assert.rejects(query('select * from workspace_activation_codes'), /permission denied/);
  await assert.rejects(query('select * from workspace_account_log'), /permission denied/);
  await assert.rejects(query('select * from workspace_auth_internal.login_account($1)', [first.id]), /permission denied/);
  await assert.rejects(query('select workspace_finish_recovery($1,$2,$3)', [first.id, session, account]), /permission denied/);
  await db.exec('reset role');
  await query("insert into auth.sessions values ($1,$2,null,now() - interval '1 minute')", [session, account]);
  assert.equal(await value('select workspace_session_active($1,$2)', [account, session]), true);
  assert.equal(await value("select workspace_set_access($1,$2,'member',false)", [first.id, account]), false);
  assert.equal(await value("select workspace_set_access($1,$2,'manager',true)", [first.id, admin]), true);
  assert.equal(await value("select workspace_set_access($1,$2,'manager',false)", [first.id, admin]), true);
  assert.deepEqual(await query('select * from workspace_login_account($1)', [first.id]), []);
  assert.equal(await value("select workspace_set_access($1,$2,'manager',true)", [first.id, admin]), true);
  assert.equal(await value('select workspace_session_active($1,$2)', [account, session]), false);
  await query("update auth.sessions set created_at=now() + interval '1 second' where id=$1", [session]);
  assert.equal(await value('select workspace_session_active($1,$2)', [account, session]), true);
  await query('delete from auth.sessions where id=$1', [session]);
  assert.equal(await value('select workspace_session_active($1,$2)', [account, session]), false);
  assert.ok((await value('select count(*)::int from workspace_account_log')) >= 5);

  assert.equal(await value("select workspace_issue_code($1,$2,'admin-pin','recovery')", [second.id, admin]), false);
  assert.equal(await value("select workspace_issue_code($1,$2,'recovery-pin','recovery')", [first.id, admin]), true);
  assert.equal(await value("select workspace_claim_code($1,'recovery-pin')", [first.id]), null);
  const recovery = await value("select workspace_claim_code($1,'recovery-pin','recovery')", [first.id]);
  assert.ok(recovery);
  assert.equal(await value('select workspace_recovery_account($1,$2)', [first.id, recovery]), account);
  assert.deepEqual(await query('select * from workspace_login_account($1)', [first.id]), []);
  assert.equal(await value("select workspace_set_access($1,$2,'admin',true)", [first.id, admin]), false);
  assert.equal(await value('select workspace_finish_activation($1,$2,$3)', [first.id, recovery, account]), false);
  assert.equal(await value('select workspace_finish_recovery($1,$2,$3)', [first.id, recovery, account]), true);
  assert.equal(await value('select workspace_finish_recovery($1,$2,$3)', [first.id, recovery, account]), false);
  assert.equal(await value("select workspace_issue_code($1,$2,'other','recovery')", [first.id, admin]), true);
  assert.equal(await value('select workspace_password_changed($1,$2)', [first.id, account]), true);
  assert.equal(await value("select workspace_claim_code($1,'other','recovery')", [first.id]), null);

  await query("update calendar_settings set value=$1 where key='responsible_people'", [JSON.stringify([
    { name: 'คุณหนึ่งใหม่', aliases: ['คุณหนึ่ง'] }, { name: 'คุณสอง' }, { name: 'กลุ่ม กพส.' },
  ])]);
  await value('select workspace_sync_people()');
  await value('select workspace_sync_people()');
  assert.equal(await value('select count(*)::int from workspace_people'), 2);
  const renamed = await query("select id,user_id from workspace_people where display_name='คุณหนึ่งใหม่'");
  const original = directory.find(person => person.display_name === 'คุณหนึ่ง');
  assert.equal(renamed[0].id, original.id);
  await query("insert into auth.sessions values ($1,$2,null,now() + interval '1 second')", [session, account]);
  await db.exec("set role authenticated");
  await query("select set_config('request.jwt.claim.sub', $1, false)", [account]);
  await query("select set_config('request.jwt.claim.session_id', $1, false)", [session]);
  const task = await value("insert into workspace_tasks (title, due_on) values ('งานส่วนตัว', '2020-01-01') returning id");
  assert.equal((await value("select workspace_task_counts()")).overdue, 1);
  await assert.rejects(query("update workspace_tasks set owner_id=$1", [second.id]), /permission denied/);
  await db.exec("reset role");
  const adminSession = '00000000-0000-4000-8000-000000000004';
  await query("insert into auth.sessions values ($1,$2,null,now())", [adminSession, admin]);
  await db.exec("set role authenticated");
  await query("select set_config('request.jwt.claim.sub', $1, false)", [admin]);
  await query("select set_config('request.jwt.claim.session_id', $1, false)", [adminSession]);
  assert.deepEqual(await query("select id from workspace_tasks"), []);
  assert.deepEqual(await query("update workspace_tasks set title='เปลี่ยน' where id=$1 returning id", [task]), []);
  await db.exec("reset role");
  await query("select set_config('request.jwt.claim.sub', $1, false)", [account]);
  await query("select set_config('request.jwt.claim.session_id', $1, false)", [session]);
  await db.exec("set role authenticated");
  assert.equal(await value("update workspace_tasks set status='done' where id=$1 returning status", [task]), 'done');
  await query("update workspace_tasks set archived_at=now() where id=$1", [task]);
  assert.equal((await value("select workspace_task_counts()")).done, 0);
  await db.exec("reset role");
  const today = await value("select (now() at time zone 'Asia/Bangkok')::date::text");
  const groupTask = {
    id: 'legacy-task', title: 'งานกลุ่ม', description: '', start_date: today, end_date: today,
    start_time: '09:00', end_time: '12:00', location: '', task_type: 'meeting',
    owners: ['(ชื่อเล่น) คุณหนึ่ง', 'คุณหนึ่ง'], attachments: [],
  };
  await db.exec("set role service_role");
  assert.equal((await value("select workspace_save_group_task($1,'create',$2)", [first.id, groupTask])).id, groupTask.id);
  assert.equal((await value("select workspace_group_agenda($1)", [first.id])).today_count, 1);
  assert.equal((await value("select workspace_group_agenda($1)", [second.id])).today_count, 0);
  const file = 'tasks/workspace/test/sample.pdf';
  await query("insert into workspace_group_uploads (path,uploader,name,mime_type,bytes) values ($1,$2,'sample.pdf','application/pdf',100)", [file, first.id]);
  await db.exec("reset role");
  await query("insert into storage.objects values ('calendar-attachments',$1,'{\"size\":100}')", [file]);
  await db.exec("set role service_role");
  groupTask.attachments = [{ path: file, name: 'Untrusted name' }];
  await assert.rejects(value("select workspace_save_group_task($1,'update',$2)", [second.id, groupTask]), /File was not uploaded/);
  const updated = await value("select workspace_save_group_task($1,'update',$2)", [first.id, groupTask]);
  assert.equal(updated.attachments[0].name, 'sample.pdf');
  assert.equal(await value("select count(*)::int from workspace_group_uploads"), 0);
  assert.equal((await value("select workspace_save_group_task($1,'update',$2)", [second.id, groupTask])).attachments[0].name, 'sample.pdf');
  console.log('Workspace accounts, personal tasks, Bangkok agenda and group file ownership checks passed');
} finally {
  await db.close();
}
