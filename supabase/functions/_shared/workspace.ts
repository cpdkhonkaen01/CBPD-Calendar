const base = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const publicKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const liveOrigin = "https://cbpd-calendar.vercel.app";

export class WorkspaceError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export type Person = {
  id: string;
  display_name: string;
  position: string;
  user_id: string | null;
  role: "member" | "manager" | "admin";
  enabled: boolean;
};

export const personFields = "id,display_name,position,user_id,role,enabled";
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function allowedOrigin(origin: string) {
  return origin === liveOrigin || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
    || (Deno.env.get("WORKSPACE_ORIGINS") ?? "").split(",").map(value => value.trim()).includes(origin);
}

export function jsonResponse(request: Request, status: number, data?: unknown) {
  const origin = request.headers.get("origin") ?? "";
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  });
  if (origin && allowedOrigin(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return new Response(data === undefined ? null : JSON.stringify(data), { status, headers });
}

export async function api<T>(path: string, options: {
  method?: string; body?: unknown; bearer?: string; usePublicKey?: boolean; prefer?: string;
} = {}): Promise<T> {
  if (!base || !serviceKey || (options.usePublicKey && !publicKey)) {
    throw new WorkspaceError(503, "ระบบบัญชียังไม่ได้ตั้งค่า");
  }
  const response = await fetch(base + path, {
    method: options.method ?? "GET",
    headers: {
      apikey: options.usePublicKey ? publicKey : serviceKey,
      Authorization: "Bearer " + (options.bearer ?? (options.usePublicKey ? publicKey : serviceKey)),
      "Content-Type": "application/json",
      ...(options.prefer ? { Prefer: options.prefer } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new WorkspaceError(response.status, "ระบบไม่สามารถดำเนินการได้");
  if (response.status === 204) return undefined as T;
  const body = await response.text();
  return (body ? JSON.parse(body) : undefined) as T;
}

export function rpc<T>(name: string, body: unknown = {}) {
  return api<T>("/rest/v1/rpc/" + name, { method: "POST", body });
}

export async function currentPerson(request: Request, adminOnly = false): Promise<Person> {
  const bearer = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!bearer) throw new WorkspaceError(401, "กรุณาเข้าสู่ระบบ");
  let user: { id: string };
  try { user = await api("/auth/v1/user", { bearer, usePublicKey: true }); }
  catch (error) {
    if (error instanceof WorkspaceError && (error.status === 401 || error.status === 403)) {
      throw new WorkspaceError(401, "เซสชันหมดอายุ กรุณาเข้าสู่ระบบอีกครั้ง");
    }
    throw error;
  }
  const [person] = await api<Person[]>("/rest/v1/workspace_people?select=" + personFields +
    "&enabled=is.true&user_id=eq." + encodeURIComponent(user.id));
  if (!person || (adminOnly && person.role !== "admin")) {
    throw new WorkspaceError(403, "บัญชีนี้ไม่มีสิทธิ์ดำเนินการ");
  }
  let sessionId: string;
  try {
    const claims = bearer.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    sessionId = JSON.parse(atob(claims)).session_id;
  } catch {
    throw new WorkspaceError(401, "เซสชันไม่ถูกต้อง");
  }
  if (!uuidPattern.test(sessionId) || !await rpc<boolean>("workspace_session_active", {
    account: user.id, session: sessionId,
  })) throw new WorkspaceError(401, "เซสชันหมดอายุ กรุณาเข้าสู่ระบบอีกครั้ง");
  return person;
}
