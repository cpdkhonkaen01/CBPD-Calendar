const calendarOrigin = "https://cbpd-calendar.vercel.app";
const pushOrigin = "https://fcm.googleapis.com";
const cors = {
  "Access-Control-Allow-Origin": calendarOrigin,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "apikey, content-type",
  "Cache-Control": "no-store",
};

function json(status: number, message: string) {
  return Response.json({ success: status === 200, message }, { status, headers: cors });
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0));
}

Deno.serve(async request => {
  if (request.headers.get("origin") !== calendarOrigin) return json(403, "เว็บไซต์นี้ไม่ได้รับอนุญาต");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json(405, "ไม่รองรับคำขอนี้");

  let endpoint: URL;
  let jwt: string;
  let key: string;
  try {
    const body = await request.text();
    if (body.length > 4096) throw new Error("Size");
    const input = JSON.parse(body);
    if (typeof input.endpoint !== "string" || typeof input.jwt !== "string" || typeof input.key !== "string") {
      throw new Error("Fields");
    }
    endpoint = new URL(input.endpoint);
    if (endpoint.origin !== pushOrigin || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !/^\/(?:fcm\/send|wp)\/[A-Za-z0-9_.:%-]+$/.test(endpoint.pathname)) {
      return json(400, "กรุณาทดสอบผ่าน Chrome บน Android");
    }
    jwt = input.jwt;
    key = input.key;
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(jwt) || !/^[A-Za-z0-9_-]{87}$/.test(key)) {
      throw new Error("Encoding");
    }
    const [header, payload, signature] = jwt.split(".");
    const decoder = new TextDecoder();
    const claims = JSON.parse(decoder.decode(decode(payload)));
    const now = Math.floor(Date.now() / 1000);
    if (JSON.parse(decoder.decode(decode(header))).alg !== "ES256" ||
      claims.aud !== pushOrigin || claims.sub !== calendarOrigin || claims.ep !== endpoint.href ||
      !Number.isInteger(claims.exp) || claims.exp < now || claims.exp > now + 180) {
      throw new Error("Claims");
    }
    const publicKey = await crypto.subtle.importKey(
      "raw", decode(key), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"],
    );
    const signed = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" }, publicKey, decode(signature),
      new TextEncoder().encode(header + "." + payload),
    );
    if (!signed) throw new Error("Signature");
  } catch {
    return json(400, "ข้อมูลทดสอบไม่ถูกต้อง กรุณาลองใหม่");
  }

  try {
    // The empty push shows only the fixed test message in the service worker.
    const result = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `vapid t=${jwt}, k=${key}`, TTL: "60" },
      body: new Uint8Array(0),
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!result.ok) return json(502, `Chrome ปฏิเสธการแจ้งเตือน (${result.status}) กรุณาลองใหม่`);
    return json(200, "ส่งข้อความทดสอบแล้ว");
  } catch {
    return json(502, "เชื่อมต่อบริการแจ้งเตือน Chrome ไม่สำเร็จ");
  }
});
