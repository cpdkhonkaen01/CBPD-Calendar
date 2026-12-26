import assert from 'node:assert/strict';

const person = '00000000-0000-4000-8000-000000000001';
const user = '00000000-0000-4000-8000-000000000002';
const session = '00000000-0000-4000-8000-000000000003';
const bearer = 'header.' + Buffer.from(JSON.stringify({ session_id: session })).toString('base64url') + '.signature';
const env = new Map([
  ['SUPABASE_URL', 'https://database.example.test'],
  ['SUPABASE_ANON_KEY', 'test-publishable'],
  ['SUPABASE_SERVICE_ROLE_KEY', 'test-service-role'],
  ['WORKSPACE_ACTIVATION_SECRET', 'test-activation-secret-xxxxxxxxx'],
]);
globalThis.Deno = { env: { get: key => env.get(key) }, serve() {} };
const { serve } = await import('../functions/workspace/index.ts');

let role = 'member';
let active = true;
let forwarded;
let storedDigest;
let storedMode;
let used = false;
let created;
let changedPassword;
let recoveredPassword;
let enabled = false;
let uploadPath;
globalThis.fetch = async (address, options) => {
  const url = new URL(address);
  const body = options.body ? JSON.parse(options.body) : null;
  if (url.pathname.startsWith('/storage/v1/object/upload/sign/calendar-attachments/')) {
    uploadPath = url.pathname.split('/calendar-attachments/')[1];
    return Response.json({ url: '/object/upload/sign/calendar-attachments/' + uploadPath + '?token=fixture' });
  }
  switch (url.pathname) {
    case '/rest/v1/rpc/workspace_password_key':
      assert.equal(options.headers.Authorization, 'Bearer test-service-role');
      assert.deepEqual(Object.keys(body).sort(), ['person', 'reserve_attempt']);
      return Response.json('a'.repeat(64));
    case '/rest/v1/rpc/workspace_clear_password_attempts':
      return new Response(null, { status: 204 });
    case '/rest/v1/rpc/workspace_save_group_task':
      forwarded = body;
      return Response.json({ id: body.data.id, title: body.data.title });
    case '/rest/v1/rpc/workspace_task_counts':
      assert.equal(options.headers.Authorization, 'Bearer ' + bearer);
      return Response.json({ open: 1, overdue: 0, done: 0 });
    case '/rest/v1/rpc/workspace_group_agenda':
      assert.deepEqual(body, { person });
      return Response.json({ today_count: 0, tomorrow_count: 0, appointments: [] });
    case '/rest/v1/workspace_tasks':
      assert.equal(options.headers.Authorization, 'Bearer ' + bearer);
      if (options.method === 'POST') assert.equal(body.owner_id, undefined);
      return Response.json([{ id: person, title: 'งานส่วนตัว' }]);
    case '/rest/v1/workspace_group_uploads':
      assert.equal(body.uploader, person);
      assert.equal(body.path, uploadPath);
      return new Response(null, { status: 201 });
    case '/auth/v1/user':
      if (options.method === 'PUT') {
        assert.equal(options.headers.Authorization, 'Bearer proof-access');
        changedPassword = body.password;
        return Response.json({ id: user });
      }
      assert.equal(options.headers.Authorization, 'Bearer ' + bearer);
      return Response.json({ id: user });
    case '/rest/v1/workspace_people':
      return Response.json([{ id: person, user_id: user, enabled: true, role }]);
    case '/rest/v1/rpc/workspace_session_active':
      assert.deepEqual(body, { account: user, session });
      return Response.json(active);
    case '/rest/v1/rpc/workspace_issue_code':
      assert.equal(body.issuer, user);
      assert.equal(body.person, person);
      storedDigest = body.digest;
      storedMode = body.mode;
      used = false;
      return Response.json(true);
    case '/rest/v1/rpc/workspace_claim_code':
      if (!used && body.person === person && body.digest === storedDigest
        && (body.mode ?? 'activation') === storedMode) {
        used = true;
        return Response.json(session);
      }
      return Response.json(null);
    case '/rest/v1/rpc/workspace_auth_account':
      return Response.json([]);
    case '/auth/v1/admin/users':
      assert.equal(body.id, session);
      created = body;
      return Response.json({ id: user });
    case '/auth/v1/admin/users/' + user:
      recoveredPassword = body.password;
      return Response.json({ id: user });
    case '/rest/v1/rpc/workspace_finish_activation':
      assert.deepEqual(body, { account: user, person, claim: session });
      enabled = true;
      return Response.json(true);
    case '/rest/v1/rpc/workspace_login_account':
      return Response.json(enabled ? [{ id: user, email: created.email }] : []);
    case '/auth/v1/token':
      assert.equal(body.email, created.email);
      if (body.password === 'incorrect value') return Response.json({}, { status: 400 });
      return Response.json({
        access_token: body.password === 'current password' ? 'proof-access' : 'test-access',
        user: { id: user },
      });
    case '/auth/v1/logout':
      assert.equal(options.headers.Authorization, 'Bearer proof-access');
      return new Response(null, { status: 204 });
    case '/rest/v1/rpc/workspace_password_changed':
      assert.deepEqual(body, { person, account: user });
      return Response.json(true);
    case '/rest/v1/rpc/workspace_recovery_account':
      assert.deepEqual(body, { person, claim: session });
      return Response.json(user);
    case '/rest/v1/rpc/workspace_finish_recovery':
      assert.deepEqual(body, { person, claim: session, account: user });
      return Response.json(true);
    default:
      throw new Error('Unexpected fetch path ' + url.pathname);
  }
};

async function post(body, authenticated = false) {
  const response = await serve(new Request('https://edge.example.test', {
    method: 'POST',
    headers: {
      origin: 'http://localhost:8090',
      'content-type': 'application/json',
      ...(authenticated ? { authorization: 'Bearer ' + bearer } : {}),
    },
    body: JSON.stringify(body),
  }));
  return { status: response.status, data: await response.json() };
}

const write = { action: 'calendar-write', operation: 'create', payload: { task: {
  id: 'group-event', title: 'งานทดสอบ', date: '2026-12-26', startTime: '09:00', endTime: '16:00',
  type: 'meeting', owners: ['เจ้าหน้าที่ทดสอบ'],
} } };
assert.equal((await post(write)).status, 401);
assert.equal(forwarded, undefined);
assert.equal((await post({ action: 'issue', person }, true)).status, 403);
assert.equal((await post(write, true)).status, 200);
assert.equal(forwarded.actor, person);
assert.deepEqual(forwarded.data.owners, ['เจ้าหน้าที่ทดสอบ']);
const upload = { action: 'calendar-write', operation: 'create-attachment-upload',
  payload: { file: { name: 'agenda.pdf', type: 'application/pdf', size: 400 } } };
assert.equal((await post(upload)).status, 401);
const signed = await post(upload, true);
assert.equal(signed.status, 200);
assert.match(signed.data.upload.path, /^tasks\/workspace\//);
assert.equal(new URL(signed.data.upload.signedUrl).hostname, 'database.example.test');
assert.equal((await post({ ...upload, payload: { file: { name: 'program.exe', size: 400 } } }, true)).status, 400);
assert.equal((await post({ action: 'dashboard' }, true)).data.counts.open, 1);
assert.equal((await post({ action: 'tasks' }, true)).data.tasks.length, 1);
assert.equal((await post({ action: 'task-create', id: person, title: 'งานส่วนตัว', status: 'todo',
  priority: 'normal', due_on: '2026-02-30' }, true)).status, 400);
assert.equal((await post({ action: 'task-create', id: person, title: 'งานส่วนตัว', status: 'todo',
  priority: 'normal', owner_id: 'another-person' }, true)).status, 200);
active = false;
assert.equal((await post(write, true)).status, 401);
active = true;
role = 'admin';
const issued = await post({ action: 'issue', person }, true);
assert.equal(issued.status, 200);
assert.match(issued.data.code, /^\d{6}$/);
assert.match(storedDigest, /^[0-9a-f]{64}$/);
const activation = { action: 'activate', person, code: issued.data.code, password: '12345' };
for (const password of ['1234', '123😀', 'ก'.repeat(25)]) {
  assert.equal((await post({ ...activation, password })).status, 400);
}
assert.equal((await post(activation)).status, 200);
assert.equal(created.email, 'staff-' + person + '@workspace.invalid');
assert.equal(created.password.length, 64);
assert.equal((await post(activation)).status, 400);
assert.equal((await post({ action: 'login', person, password: activation.password })).data.session.access_token, 'test-access');
const change = { action: 'change-password', currentPassword: 'current password', password: 'New Example Pass 123!' };
assert.equal((await post(change)).status, 401);
assert.equal((await post({ ...change, currentPassword: 'incorrect value' }, true)).status, 400);
assert.equal(changedPassword, undefined);
assert.equal((await post(change, true)).status, 200);
assert.equal(changedPassword, change.password);
role = 'member';
assert.equal((await post({ action: 'issue-recovery', person }, true)).status, 403);
role = 'admin';
const reset = await post({ action: 'issue-recovery', person }, true);
assert.equal(reset.status, 200);
const recovery = { action: 'recover', person, code: reset.data.code, password: 'E1f!2' };
assert.equal((await post({ ...recovery, action: 'activate' })).status, 400);
assert.equal(recoveredPassword, undefined);
assert.equal((await post(recovery)).status, 200);
assert.equal(recoveredPassword.length, 64);
assert.notEqual(recoveredPassword, created.password);
assert.equal((await post(recovery)).status, 400);
console.log('Workspace Edge activation, recovery, session, private task and native calendar checks passed');
