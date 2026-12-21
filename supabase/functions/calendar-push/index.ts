import webpush from "npm:web-push@3.6.7";

const origin = "https://cbpd-calendar.vercel.app";
const base = Deno.env.get("SUPABASE_URL") + "/rest/v1/";
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const cors = {
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "apikey,content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const reply = (data: object, status = 200) =>
  Response.json(data, { status, headers: cors });

async function db(path: string, method = "GET", data?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error("Database " + res.status);
  return res.json();
}

type Device = { endpoint: string; keys: { p256dh: string; auth: string } };
type Job = Device & {
  device_id: string;
  task_id: string;
  log_id: number;
  title: string;
  location: string;
  starts_at: string;
  attempts: number;
};
type Vapid = { publicKey: string; privateKey: string };

async function getKeys(): Promise<Vapid> {
  const [config] = await db("calendar_push_config?select=vapid");
  if (config.vapid) return config.vapid;
  const generated = webpush.generateVAPIDKeys();
  await db("calendar_push_config?vapid=is.null", "PATCH", { vapid: generated });
  return (await db("calendar_push_config?select=vapid"))[0].vapid;
}

function validDevice(device: Device) {
  if (
    typeof device?.endpoint !== "string" || device.endpoint.length > 1800 ||
    typeof device.keys?.auth !== "string" ||
    !/^[\w-]{22}$/.test(device.keys.auth) ||
    typeof device.keys.p256dh !== "string" ||
    !/^B[\w-]{86}$/.test(device.keys.p256dh)
  ) return false;
  // Only accept HTTPS push services, with no credentials, ports or redirects.
  return /^https:\/\/(?:fcm\.googleapis\.com\/(?:fcm\/send|wp)|web\.push\.apple\.com|updates\.push\.services\.mozilla\.com\/wpush\/v[12]|[a-z0-9.-]+\.notify\.windows\.com\/w[0-9]+)\/[a-zA-Z0-9_:.%=-]+$/
    .test(device.endpoint) ||
    /^https:\/\/[a-z0-9.-]+\.notify\.windows\.com\/w[0-9]+\/\?token=[a-zA-Z0-9_%+/.=-]+$/
      .test(device.endpoint);
}

async function send(
  device: Device,
  vapid: Vapid,
  payload: object,
  ttl: number,
) {
  if (!validDevice(device)) return 400;
  let request;
  try {
    request = webpush.generateRequestDetails(device, JSON.stringify(payload), {
      vapidDetails: { subject: origin, ...vapid },
      TTL: ttl,
      urgency: "high",
    });
  } catch {
    return 400;
  }
  try {
    const response = await fetch(device.endpoint, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return response.status;
  } catch {
    return 503;
  }
}
const accepted = (code: number) => code >= 200 && code < 300;

async function deliver(job: Job, vapid: Vapid) {
  const start = Date.parse(job.starts_at);
  const ttl = Math.ceil((start + 60000 - Date.now()) / 1000);
  const time = new Intl.DateTimeFormat("th-TH", {
    timeZone: "Asia/Bangkok",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(start);
  const code = ttl <= 0 ? 408 : await send(job, vapid, {
    title: "ปฏิทิน กพส. · " + time + " น.",
    body: [job.title, job.location].filter(Boolean).join(" · ").slice(0, 500),
    tag: "calendar-" + job.task_id + "-" + start,
    task: job.task_id,
    date: new Date(start + 25200000).toISOString().slice(0, 10),
  }, ttl);
  const expired = code === 404 || code === 410;
  const status = accepted(code)
    ? "sent"
    : expired
    ? "expired"
    : (code >= 500 || code === 429) && job.attempts < 3 && ttl > 60
    ? "retry"
    : "failed";
  await db("calendar_push_log?id=eq." + job.log_id, "PATCH", { status });
  if (expired) {
    await db("calendar_push_devices?id=eq." + job.device_id, "DELETE");
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { headers: cors });
  }
  if (request.method !== "POST") return reply({}, 405);
  try {
    const raw = await request.text();
    if (raw.length > 4096) return reply({}, 413);
    const input = JSON.parse(raw);
    if (input.action === "dispatch") {
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(input.ticket)) {
        return reply({}, 403);
      }
      const jobs: Job[] = await db("rpc/calendar_push_claim", "POST", {
        p_ticket: input.ticket,
      });
      if (!jobs.length) return reply({}, 403);
      const vapid = await getKeys();
      for (let i = 0; i < jobs.length; i += 20) {
        await Promise.allSettled(
          jobs.slice(i, i + 20).map((job) => deliver(job, vapid)),
        );
      }
      return reply({ processed: jobs.length });
    }
    if (request.headers.get("origin") !== origin) return reply({}, 403);
    if (input.action === "key") {
      return reply({ publicKey: (await getKeys()).publicKey });
    }
    const device: Device = input.subscription;
    if (!validDevice(device)) {
      return reply({ message: "ยังไม่รองรับบริการแจ้งเตือนของเบราว์เซอร์นี้" }, 400);
    }
    const { endpoint, keys: { p256dh, auth } } = device;
    // The subscription URL is a capability. Keep it out of REST access logs.
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(endpoint),
    );
    const fingerprint = Array.from(
      new Uint8Array(digest),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    const [row] = await db(
      "calendar_push_devices?select=id,keys&fingerprint=eq." + fingerprint,
    );
    if (row && (row.keys.auth !== auth || row.keys.p256dh !== p256dh)) {
      return reply({}, 403);
    }
    if (input.action === "status") return reply({ active: !!row });
    if (input.action === "unsubscribe") {
      if (row) await db("calendar_push_devices?id=eq." + row.id, "DELETE");
      return reply({ active: false });
    }
    if (input.action === "subscribe") {
      if (!row) {
        await crypto.subtle.importKey(
          "raw",
          Uint8Array.from(
            atob(p256dh.replaceAll("-", "+").replaceAll("_", "/") + "="),
            (c) => c.charCodeAt(0),
          ),
          { name: "ECDH", namedCurve: "P-256" },
          false,
          [],
        );
        await db("calendar_push_devices", "POST", {
          endpoint,
          fingerprint,
          keys: { p256dh, auth },
        });
      }
      return reply({ active: true });
    }
    if (input.action === "test" && row) {
      const after = new Date(Date.now() - 30000).toISOString();
      const updated = await db(
        "calendar_push_devices?id=eq." + row.id +
          "&or=(last_test.is.null,last_test.lt." + after + ")",
        "PATCH",
        { last_test: new Date().toISOString() },
      );
      if (!updated.length) {
        return reply({ message: "กรุณารอ 30 วินาทีก่อนทดสอบอีกครั้ง" }, 429);
      }
      const code = await send(device, await getKeys(), {
        title: "ปฏิทินงาน กพส.",
        body: "เครื่องนี้รับการแจ้งเตือนได้แล้ว",
        tag: "calendar-test",
      }, 60);
      if (!accepted(code)) {
        return reply({
          message: "ส่งไม่สำเร็จ (" + code + ") ลองปิดแล้วเปิดรับแจ้งเตือนอีกครั้ง",
        }, 502);
      }
      return reply({ success: true });
    }
    return reply({}, 400);
  } catch (error) {
    console.error(
      "calendar push",
      error instanceof Error ? error.name : "error",
    );
    return reply({ message: "ระบบแจ้งเตือนไม่พร้อม กรุณาลองใหม่" }, 500);
  }
});
