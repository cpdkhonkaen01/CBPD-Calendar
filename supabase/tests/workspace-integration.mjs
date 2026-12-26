import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.env.WORKSPACE_TEST_URL);
assert.ok(['127.0.0.1', 'localhost'].includes(base.hostname), 'This test requires an isolated loopback Supabase');
const anon = process.env.WORKSPACE_TEST_ANON;
const service = process.env.WORKSPACE_TEST_SERVICE;
assert.ok(anon && service, 'Local test keys are required');

async function request(path, { method = 'GET', key = anon, token = key, body, status = 200, prefer } = {}) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: {
      apikey: key, authorization: 'Bearer ' + token, 'content-type': 'application/json',
      origin: 'http://localhost:8080', ...(prefer ? { prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, status, path + (body?.action ? ' [' + body.action + ']' : '') +
    ' returned ' + response.status + ' ' + text.slice(0, 300));
  return text ? JSON.parse(text) : undefined;
}

const edge = (action, payload, token, status) => request('/functions/v1/workspace', {
  method: 'POST', token, status, body: { action, ...payload },
});

let directory;
for (let attempt = 0; attempt < 25; attempt++) {
  try {
    directory = await edge('directory');
    break;
  } catch (error) {
    if (attempt === 24) throw error;
    await delay(2000);
  }
}
const admin = directory.people.find(row => row.display_name === 'Staff Admin');
const member = directory.people.find(row => row.display_name === 'Staff Member');
assert.ok(admin && member);
assert.equal(directory.people.length, 2);
const registration = await fetch(new URL('/auth/v1/signup', base), {
  method: 'POST',
  headers: { apikey: anon, 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'visitor@example.com', password: 'Visitor local pass 105!' }),
});
assert.equal(registration.ok, false, 'Public Auth registration must be disabled');
const adminPassword = 'Ts2!9';
const bootstrap = randomBytes(32).toString('hex');
const setupCode = 'Z9bty';
const digest = createHash('sha256').update('bootstrap:' + admin.id + ':' + bootstrap + ':' + setupCode).digest('hex');
assert.equal(await request('/rest/v1/rpc/workspace_prepare_first_admin', {
  method: 'POST', key: service, body: { person: admin.id, digest },
}), true);
await edge('activate', { person: admin.id, code: '123456', password: adminPassword }, undefined, 400);
const setup = { person: admin.id, bootstrap, code: setupCode, password: adminPassword };
await edge('activate', { ...setup, code: '' }, undefined, 400);
await edge('activate', { ...setup, code: 'wrong' }, undefined, 400);
await edge('activate', { ...setup, bootstrap: undefined }, undefined, 400);
await edge('activate', { ...setup, password: adminPassword.slice(1) }, undefined, 400);
await edge('activate', setup);
await edge('activate', setup, undefined, 400);
assert.equal(await request('/rest/v1/rpc/workspace_prepare_first_admin', {
  method: 'POST', key: service, body: { person: member.id, digest },
}), false);
const adminSession = (await edge('login', { person: admin.id, password: adminPassword })).session.access_token;
const code = (await edge('issue', { person: member.id }, adminSession)).code;
const password = 'Local member pass 207!';
await edge('activate', { person: member.id, code, password });
await edge('activate', { person: member.id, code, password }, undefined, 400);
const memberSession = (await edge('login', { person: member.id, password })).session.access_token;
assert.equal((await edge('me', {}, memberSession)).person.id, member.id);

const personal = crypto.randomUUID();
await edge('task-create', { id: personal, title: 'Private fixture', status: 'todo', priority: 'normal' }, memberSession);
assert.equal((await edge('tasks', {}, memberSession)).tasks[0].id, personal);
assert.equal((await edge('tasks', {}, adminSession)).tasks.length, 0);
await edge('task-update', { id: personal, title: 'Wrong owner', status: 'done', priority: 'normal' }, adminSession, 404);

const pdf = new Blob(['%PDF-1.4\nFixture\n'], { type: 'application/pdf' });
const upload = (await edge('calendar-write', {
  operation: 'create-attachment-upload', payload: { file: { name: 'fixture.pdf', type: pdf.type, size: pdf.size } },
}, memberSession)).upload;
const signed = new URL(upload.signedUrl);
const form = new FormData();
form.append('cacheControl', '3600');
form.append('', pdf, 'fixture.pdf');
const put = await fetch(new URL(signed.pathname + signed.search, base), { method: 'PUT', body: form });
assert.ok(put.ok, 'Signed upload returned ' + put.status);

const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const id = crypto.randomUUID();
const event = { id, title: 'Public appointment', date: today, startTime: '09:00', endTime: '10:00',
  type: 'meeting', owners: ['Staff Member'], attachments: [{ path: upload.path }] };
await edge('calendar-write', { operation: 'create', payload: { task: event } }, memberSession);
const publicRows = await request('/rest/v1/calendar_tasks?select=id,attachments&id=eq.' + id);
assert.equal(publicRows[0].attachments[0].name, 'fixture.pdf');
assert.equal((await edge('dashboard', {}, memberSession)).group.appointments[0].id, id);
assert.equal((await edge('dashboard', {}, adminSession)).group.appointments.length, 0);
assert.equal((await edge('agenda', { from: today, to: today, group: 'mine' }, memberSession)).group[0].id, id);
assert.equal((await edge('agenda', { from: today, to: today, group: 'mine' }, adminSession)).group.length, 0);
assert.equal((await edge('agenda', { from: today, to: today, group: 'team' }, adminSession)).group[0].id, id);
const publishedFile = await fetch(new URL('/storage/v1/object/public/calendar-attachments/' + upload.path, base));
assert.ok(publishedFile.ok, 'Public file was not readable');
assert.equal(await publishedFile.text(), await pdf.text());
await edge('calendar-write', { operation: 'delete', payload: { id } }, undefined, 401);
await edge('calendar-write', { operation: 'delete', payload: { id } }, memberSession);
assert.equal((await request('/rest/v1/calendar_tasks?select=id&id=eq.' + id)).length, 0);

await edge('change-password', { currentPassword: 'Wrong current pass!', password: 'Changed local pass 301!' }, memberSession, 400);
const changedPassword = 'F7v!4';
await edge('change-password', { currentPassword: password, password: changedPassword.slice(1) }, memberSession, 400);
await edge('change-password', { currentPassword: password, password: changedPassword }, memberSession);
await edge('me', {}, memberSession, 401);
await edge('login', { person: member.id, password }, undefined, 401);
const changedSession = (await edge('login', { person: member.id, password: changedPassword })).session.access_token;
const recoveredPassword = 'Rq!68';
const recoveryCode = (await edge('issue-recovery', { person: member.id }, adminSession)).code;
await edge('recover', { person: member.id, code: recoveryCode, password: recoveredPassword.slice(1) }, undefined, 400);
await edge('recover', { person: member.id, code: recoveryCode, password: recoveredPassword });
await edge('recover', { person: member.id, code: recoveryCode, password: recoveredPassword }, undefined, 400);
await edge('me', {}, changedSession, 401);
const recoveredSession = (await edge('login', { person: member.id, password: recoveredPassword })).session.access_token;
assert.equal((await edge('tasks', {}, recoveredSession)).tasks[0].id, personal);
const series = crypto.randomUUID();
const weekly = { id: series, title: 'Private weekly', starts_on: '2027-01-01', ends_on: '2027-01-01',
  start_time: '10:00', end_time: '11:30', repeat_rule: 'weekly', repeat_until: '2027-01-20' };
await edge('event-create', weekly, recoveredSession);
await edge('event-create', weekly, recoveredSession);
await edge('event-update', { ...weekly, title: 'Inaccessible' }, adminSession, 404);
await edge('event-create', { ...weekly, starts_on: '2027-02-29' }, recoveredSession, 400);
const range = { from: '2027-01-07', to: '2027-02-01', group: 'hide' };
assert.deepEqual((await edge('agenda', range, recoveredSession)).personal.map(item => item.occurrence_start),
  ['2027-01-08', '2027-01-15']);
assert.equal((await edge('agenda', range, adminSession)).personal.length, 0);
assert.equal((await request('/rest/v1/workspace_events?select=id&id=eq.' + series, { token: adminSession })).length, 0);
await edge('holiday-save', { holiday_on: '2027-01-18', title: 'Fixture holiday' }, recoveredSession, 403);
await edge('holiday-save', { holiday_on: '2027-01-18', title: 'Fixture holiday' }, adminSession);
assert.equal((await edge('agenda', range, recoveredSession)).holidays[0].holiday_on, '2027-01-18');
await edge('holiday-delete', { holiday_on: '2027-01-18' }, adminSession);
await edge('event-archive', { id: series }, recoveredSession);
assert.equal((await edge('agenda', range, recoveredSession)).personal.length, 0);

const monday = '2027-01-18';
const block = { id: crypto.randomUUID(), task_id: personal, planned_on: monday, start_time: '09:00', minutes: 90 };
const manual = { id: crypto.randomUUID(), title: 'Daily follow-up', planned_on: monday };
await edge('plan-create', block, adminSession, 404);
await edge('plan-create', block, recoveredSession);
await edge('plan-create', { ...block, id: crypto.randomUUID() }, recoveredSession, 409);
await edge('plan-create', manual, recoveredSession);
await edge('plan-reorder', { planned_on: monday, ids: [manual.id, block.id] }, recoveredSession);
const savedPlan = (await edge('plan-list', { planned_on: monday }, recoveredSession)).items;
assert.deepEqual(savedPlan.map(item => item.id), [manual.id, block.id]);
assert.equal(savedPlan[1].task.title, 'Private fixture');
assert.equal((await edge('plan-list', { planned_on: monday }, adminSession)).items.length, 0);
await edge('plan-complete', { id: block.id, done: true }, recoveredSession);
assert.equal((await edge('task-detail', { id: personal }, recoveredSession)).task.status, 'done');
await edge('plan-update', { ...manual, planned_on: '2027-01-19' }, recoveredSession);
await edge('plan-delete', { id: block.id }, recoveredSession);
assert.equal((await edge('plan-list', { planned_on: monday }, recoveredSession)).items.length, 0);
assert.equal((await edge('plan-list', { planned_on: '2027-01-19' }, recoveredSession)).items[0].id, manual.id);
assert.equal((await edge('task-detail', { id: personal }, recoveredSession)).task.id, personal);
await edge('task-status', { id: personal, from: 'done', status: 'review' }, adminSession, 409);
await edge('task-status', { id: personal, from: 'todo', status: 'review' }, recoveredSession, 409);
assert.equal((await edge('task-status', { id: personal, from: 'done', status: 'review' }, recoveredSession)).task.status, 'review');

const projectId = crypto.randomUUID();
const project = { id: projectId, title: 'Fiscal project', fiscal_year: 2570, starts_on: '2027-01-01', ends_on: '2027-03-01',
  budget: 500, visibility: 'private', status: 'doing', priority: 'normal' };
await edge('project-create', project, recoveredSession);
assert.equal((await edge('project-list', {}, adminSession)).items.length, 0);
await edge('project-detail', { id: projectId }, adminSession, 404);
const noteId = crypto.randomUUID();
const note = { id: noteId, title: 'Private quarterly checklist', content: '- [ ] Search phrase for owners', tags: ['quarterly'] };
const createdNote = (await edge('note-create', note, recoveredSession)).note;
await edge('note-detail', { id: noteId }, adminSession, 404);
assert.equal((await edge('global-search', { query: 'Search phrase' }, adminSession)).notes.length, 0);
assert.equal((await edge('global-search', { query: 'Search phrase' }, recoveredSession)).notes[0].id, noteId);
await edge('note-share', { id: noteId, person_id: admin.id }, recoveredSession);
assert.equal((await edge('note-detail', { id: noteId }, adminSession)).owned, false);
await edge('note-update', { ...note, updated_at: createdNote.updated_at }, adminSession, 403);
const converted = (await edge('note-to-task', { id: noteId, task_id: crypto.randomUUID() }, recoveredSession)).task;
assert.equal((await edge('note-to-task', { id: noteId, task_id: crypto.randomUUID() }, recoveredSession)).task, converted);
await edge('note-update', { ...note, title: 'Stale update', updated_at: createdNote.updated_at }, recoveredSession, 409);
await edge('note-unshare', { id: noteId, person_id: admin.id }, recoveredSession);
await edge('note-detail', { id: noteId }, adminSession, 404);

const defaultNotice = (await edge('notification-preferences', {}, recoveredSession)).preferences;
assert.equal(defaultNotice.digest_hour, 8);
await edge('notification-save', { ...defaultNotice, digest_hour: 9, business_days: true }, recoveredSession);
await edge('notification-save', { ...defaultNotice, digest_hour: 10, business_days: true }, recoveredSession);
assert.equal((await edge('notification-preferences', {}, recoveredSession)).preferences.digest_hour, 10);
await edge('notification-test', {}, recoveredSession);
await edge('notification-test', {}, recoveredSession);
const notice = (await edge('notification-list', { kind: 'test' }, recoveredSession)).items;
assert.equal(notice.length, 1);
assert.equal((await edge('notification-list', { kind: 'test' }, adminSession)).items.length, 0);
await edge('notification-read', { id: notice[0].id }, adminSession, 404);
await edge('notification-read-all', {}, recoveredSession);
assert.equal((await edge('notification-list', { kind: 'test', unread: true }, recoveredSession)).items.length, 0);
await edge('notification-snooze', { id: notice[0].id, minutes: 60 }, recoveredSession);
assert.equal((await edge('notification-list', { kind: 'test' }, recoveredSession)).items.length, 0);
await edge('project-update', { ...project, visibility: 'shared' }, recoveredSession);
await edge('project-member-add', { project_id: projectId, person_id: admin.id }, recoveredSession);
assert.equal((await edge('project-detail', { id: projectId }, adminSession)).owned, false);
await edge('project-update', { ...project, title: 'Unauthorized change' }, adminSession, 403);
const item = { project_id: projectId, starts_on: '2027-01-17', ends_on: '2027-01-19', status: 'doing',
  checklist: [{ text: 'Review', done: true }] };
await edge('project-milestone-save', { ...item, id: crypto.randomUUID(), title: 'Sign-off', assignee_id: admin.id,
  weight: 3, progress: 80 }, recoveredSession);
await edge('project-milestone-save', { ...item, id: crypto.randomUUID(), title: 'Handover',
  progress: 40 }, recoveredSession);
assert.equal((await edge('agenda', range, adminSession)).projects[0].title, 'Sign-off');
assert.equal((await edge('agenda', range, recoveredSession)).projects[0].title, 'Handover');
await edge('project-expense-save', { project_id: projectId, id: crypto.randomUUID(), amount: 600, paid_on: monday,
  details: 'Expense fixture' }, recoveredSession);
await edge('project-kpi-save', { project_id: projectId, id: crypto.randomUUID(), title: 'Sites',
  kind: 'quantitative', target_value: 12, actual_value: 8 }, recoveredSession);
const savedProject = await edge('project-detail', { id: projectId }, recoveredSession);
assert.equal(savedProject.totals.spent, 600);
assert.equal(savedProject.totals.progress, 70);
const clone = crypto.randomUUID();
await edge('project-clone', { project_id: projectId, target_id: clone, title: 'Next fiscal year', fiscal_year: 2571 }, recoveredSession);
const cloned = await edge('project-detail', { id: clone }, recoveredSession);
assert.equal(cloned.project.starts_on, '2028-01-01');
assert.equal(cloned.project.visibility, 'private');
assert.equal(cloned.expenses.length, 0);
assert.equal(cloned.kpis[0].target_value, 12);
assert.equal(cloned.kpis[0].actual_value, null);
assert.equal(cloned.milestones[0].checklist[0].done, false);
await edge('project-member-remove', { project_id: projectId, person_id: admin.id }, recoveredSession);
await edge('project-detail', { id: projectId }, adminSession, 404);
const teamId = crypto.randomUUID();
const assigned = { id: teamId, title: 'Government assignment', due_on: today, priority: 'high', assignees: [admin.id] };
await edge('team-create', assigned, recoveredSession, 403);
await edge('team-create', assigned, adminSession);
await edge('team-detail', { id: teamId }, recoveredSession, 404);
await edge('team-edit', { ...assigned, assignees: [member.id, admin.id] }, adminSession);
assert.equal((await edge('team-detail', { id: teamId }, recoveredSession)).item.id, teamId);
assert.equal((await edge('agenda', { from: today, to: today, group: 'hide' }, recoveredSession)).assigned[0].id, teamId);
assert.equal((await edge('notification-list', { kind: 'assigned' }, recoveredSession)).items[0].target_id, teamId);
await edge('team-approved', { id: teamId }, recoveredSession, 403);
await edge('team-submitted', { id: teamId, progress: 100, result: 'Fixture finished' }, recoveredSession);
await edge('team-returned', { id: teamId, message: 'Please add the evidence' }, adminSession);
await edge('team-submitted', { id: teamId, progress: 100, result: 'Evidence added' }, recoveredSession);
await edge('team-approved', { id: teamId }, adminSession);
await edge('team-workload', {}, recoveredSession, 403);
assert.equal((await edge('team-workload', {}, adminSession)).rows.find(row => row.person_id === member.id).done, 1);
const result = await edge('performance-report', { from: today, to: today }, recoveredSession);
assert.equal(result.assigned, 1);
assert.equal(result.on_time, 1);
assert.equal(result.with_deadline, 1);
await edge('performance-report', { from: '2020-01-01', to: today }, recoveredSession, 400);
for (const token of [anon, recoveredSession]) {
  for (const name of ['workspace_password_key', 'workspace_clear_password_attempts']) {
    const denied = await fetch(new URL('/rest/v1/rpc/' + name, base), {
      method: 'POST',
      headers: { apikey: anon, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ person: member.id, ...(name.endsWith('_key') ? { reserve_attempt: false } : {}) }),
    });
    assert.ok([401, 403, 404].includes(denied.status), 'Private credential RPC must reject client calls');
  }
}
await Promise.all(Array.from({ length: 5 }, () =>
  edge('login', { person: member.id, password: 'wrong' }, undefined, 401)));
await edge('login', { person: member.id, password: recoveredPassword }, undefined, 429);
await edge('login', { person: admin.id, password: adminPassword });
console.log('Isolated Supabase Auth, password recovery, RLS, Edge Functions, Storage and public calendar verified');
