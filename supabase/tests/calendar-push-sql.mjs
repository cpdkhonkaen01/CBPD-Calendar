import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import fs from "node:fs";
import assert from "node:assert/strict";
import process from "node:process";
(async () => {
  const db = new PGlite();
  await db.exec(`
 create role anon;
 create role authenticated;
 create role service_role bypassrls;
 create table calendar_settings(key text constraint calendar_settings_allowed_key check(key in ('responsible_people','task_types')),value jsonb);
 create table calendar_tasks(id text primary key,title text,location text,start_date date,start_time time,end_time time);
 create schema cron;
 create table jobs(name text,job text);
 create function cron.schedule(text,text,text) returns void language sql as $$insert into jobs values($1,$3)$$;
 create schema net;
 create table calls(body jsonb);
 create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns void language sql as $$insert into calls values($3)$$;
 insert into calendar_settings values('responsible_people','[{"name":"someone"}]'),('task_types','[{"key":"example"}]');
 `);
  for (const name of ["20261221000100_web_reminders.sql", "20261221021153_calendar_push.sql"]) {
    await db.exec(
      fs.readFileSync("supabase/migrations/" + name, "utf8").replace(
        /^create extension .*$/gm,
        "",
      ),
    );
  }
  const rows = async (q) => (await db.query(q)).rows;
  const run =
    (await rows("select job from jobs where name='calendar-push-minute'"))[0]
      .job;
  const claims = async () =>
    rows(
      "select * from calendar_push_claim((select ticket from calendar_push_config))",
    );
  await db.exec(`set timezone='Asia/Bangkok';
 insert into calendar_push_devices(endpoint,keys,fingerprint) values('device1','{}','1'),('device2','{}','2');
 insert into calendar_tasks select 'a','test',null,(now()+interval '29 min')::date,(now()+interval '29 min')::time,time '23:00';
 insert into calendar_tasks select 'b','full',null,current_date,time '00:00',time '23:59';
 insert into calendar_tasks select 'c','later',null,(now()+interval '34 min')::date,(now()+interval '34 min')::time,time '23:00';
 `);
  await db.exec(run);
  assert.equal((await rows("select * from calls")).length, 0);
  await db.exec("insert into calendar_settings values ('web_reminder','[30]')");
  await db.exec(run);
  assert.equal((await rows("select * from calls")).length, 1);
  assert.equal(
    (await rows("select * from calendar_push_claim(gen_random_uuid())")).length,
    0,
  );
  assert.equal((await claims()).length, 2);
  assert.equal((await claims()).length, 0);
  await db.exec(run);
  assert.equal((await rows("select * from calls")).length, 1);
  await db.exec("update calendar_push_log set status='retry' where id=1");
  await db.exec(run);
  assert.equal((await claims()).length, 1);
  await db.exec(
    "update calendar_push_log set status='sent'; update calendar_tasks set start_time=start_time-interval '1 minute' where id='a'",
  );
  await db.exec(run);
  assert.equal((await claims()).length, 2);
  await db.exec(
    "update calendar_settings set value='[null]' where key='web_reminder';update calendar_tasks set start_time=start_time-interval '1 minute' where id='a'",
  );
  assert.equal((await rows("select * from calendar_push_due")).length, 0);
  await db.exec("set role anon");
  await assert.rejects(
    rows("select * from calendar_push_config"),
    /permission denied/,
  );
  await assert.rejects(claims(), /permission denied/);
  console.log("SQL passed");
  await db.close();
})().catch((e) => {
  console.error(e.message, e.detail, e.where, e.position);
  process.exitCode = 1;
});
