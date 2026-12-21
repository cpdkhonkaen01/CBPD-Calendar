import webpush from "npm:web-push@3.6.7";
import assert from "node:assert/strict";
Deno.env.set("SUPABASE_URL", "https://example.org");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test");
const vapid = webpush.generateVAPIDKeys();
const device = {
  endpoint: "https://web.push.apple.com/test",
  keys: {
    p256dh: webpush.generateVAPIDKeys().publicKey,
    auth: "AAAAAAAAAAAAAAAAAAAAAA",
  },
};
let record, handler, pushes = 0, logs = [], result = 201;
Deno.serve = (fn) => handler = fn;
globalThis.fetch = async (url, opt) => {
  const data = opt.method === "POST" && url === device.endpoint
    ? null
    : JSON.parse(opt.body || "null");
  if (url === device.endpoint) {
    assert.ok(opt.headers.Authorization);
    assert.ok(opt.body.length > 100);
    assert.equal(opt.redirect, "error");
    pushes++;
    return new Response(null, { status: result });
  }
  if (url.includes("calendar_push_config")) return Response.json([{ vapid }]);
  if (url.includes("calendar_push_devices")) {
    if (opt.method === "POST") record = { ...data, id: "1234" };
    if (opt.method === "DELETE") record = null;
    return Response.json(record ? [record] : []);
  }
  if (url.includes("calendar_push_claim")) {
    return Response.json([{
      ...record,
      device_id: record.id,
      task_id: "1",
      log_id: 1,
      title: "Meeting",
      location: "Office",
      starts_at: new Date(Date.now() + 600000),
      attempts: 1,
    }]);
  }
  if (url.includes("calendar_push_log")) {
    logs.push(data.status);
    return Response.json([]);
  }
  throw Error("unexpected route");
};
await import("../functions/calendar-push/index.ts");
const run = async (action, expected = 200, subscription = device) => {
  const r = await handler(
    new Request("https://example.org/", {
      method: "POST",
      headers: { origin: "https://cbpd-calendar.vercel.app" },
      body: JSON.stringify({
        action,
        subscription,
        ticket: crypto.randomUUID(),
      }),
    }),
  );
  assert.equal(r.status, expected);
  return r.json();
};
assert.deepEqual(await run("key"), { publicKey: vapid.publicKey });
await run("subscribe", 400, {
  ...device,
  endpoint: "https://example.org/test",
});
assert.equal((await run("subscribe")).active, true);
assert.equal((await run("status")).active, true);
await run("test");
await run("dispatch");
result = 503;
await run("dispatch");
result = 410;
await run("dispatch");
assert.deepEqual(logs, ["sent", "retry", "expired"]);
assert.equal(pushes, 4);
assert.equal(record, null);
await run("subscribe");
await run("unsubscribe");
assert.equal(record, null);
console.log("Deno passed");
