import {
  allowedOrigin, api, currentPerson, jsonResponse, type Person, personFields, rpc,
  uuidPattern, WorkspaceError,
} from "../_shared/workspace.ts";
import { workspaceTasks } from "./tasks.ts";
import { calendarWrite } from "./calendar.ts";
import { workspaceAgenda } from "./agenda.ts";
import { workspaceProjects } from "./projects.ts";
import { workspaceProductivity } from "./productivity.ts";
import { workspaceTeam } from "./team.ts";

type AuthAccount = { id: string; email: string };
type CodePurpose = "activation" | "recovery";
type AuthSession = { access_token: string; user: { id: string } };
const errorCode = () => new WorkspaceError(400, "รหัสเปิดใช้งานไม่ถูกต้องหรือหมดอายุ");

function passwordInput(value: unknown) {
  if (typeof value !== "string" || value.length > 72 || Array.from(value).length < 5 || new TextEncoder().encode(value).length > 72) {
    throw new WorkspaceError(400, "ใช้รหัสผ่านอย่างน้อย 5 ตัวอักษร รวมไม่เกิน 72 ไบต์");
  }
  return value;
}

// Preserve every previously valid credential (the old limit was 12 UTF-16 units).
// Short credentials use a per-person Vault pepper before Supabase Auth's bcrypt.
async function authPassword(person: string, value: string, reserveAttempt = false) {
  if (value.length >= 12) return value;
  const pepper = await rpc<string | null>("workspace_password_key", { person, reserve_attempt: reserveAttempt });
  if (!pepper && reserveAttempt) throw new WorkspaceError(429, "ลองรหัสผ่านหลายครั้งแล้ว กรุณาลองอีกครั้งใน 15 นาที");
  if (!pepper || !/^[a-f0-9]{64}$/.test(pepper)) throw new WorkspaceError(503, "ระบบบัญชียังไม่พร้อมใช้งาน");
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", bytes.encode(pepper),
    { name: "HMAC", hash: "SHA-384" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, bytes.encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

async function clearAttempts(person: string) {
  // A cleanup error must not turn an already committed password change into a failure.
  await rpc("workspace_clear_password_attempts", { person }).catch(() => {
    console.warn("Workspace attempt counter cleanup failed");
  });
}

function randomCode() {
  const sample = new Uint32Array(1);
  do { crypto.getRandomValues(sample); } while (sample[0] >= 4294000000);
  return String(sample[0] % 1000000).padStart(6, "0");
}

async function codeHash(person: string, code: string, purpose: CodePurpose = "activation") {
  const secret = Deno.env.get("WORKSPACE_ACTIVATION_SECRET") ?? "";
  if (!secret) {
    const digest = await rpc<string | null>("workspace_activation_digest", { person, code, purpose });
    if (digest) return digest;
    throw new WorkspaceError(503, "ระบบเปิดใช้งานบัญชียังไม่ได้ตั้งค่า");
  }
  if (secret.length < 32) throw new WorkspaceError(503, "ระบบเปิดใช้งานบัญชียังไม่ได้ตั้งค่า");
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(purpose + ":" + person + ":" + code));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function activate(person: string, code: string, password: string, bootstrap?: string) {
  let claim: string | null;
  if (bootstrap) {
    if (!/^[0-9a-f]{64}$/.test(bootstrap) || !/^[a-zA-Z0-9]{5}$/.test(code)) throw errorCode();
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("bootstrap:" + person + ":" + bootstrap + ":" + code));
    const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    claim = await rpc<string | null>("workspace_claim_bootstrap", { person, digest });
  } else {
    if (!/^\d{6}$/.test(code)) throw errorCode();
    claim = await rpc<string | null>("workspace_claim_code", { person, digest: await codeHash(person, code) });
  }
  if (!claim) throw errorCode();
  const [previous] = await rpc<AuthAccount[]>("workspace_auth_account", { person });
  let account: AuthAccount;
  if (previous) {
    account = await api("/auth/v1/admin/users/" + previous.id, { method: "PUT", body: { password } });
  } else {
    account = await api("/auth/v1/admin/users", { method: "POST", body: {
      id: claim, email: "staff-" + person + "@workspace.invalid", password, email_confirm: true,
      app_metadata: { workspace_person: person },
    } });
  }
  if (!await rpc<boolean>("workspace_finish_activation", { person, claim, account: account.id })) {
    throw new WorkspaceError(409, "เปิดใช้งานไม่สำเร็จ กรุณาติดต่อผู้ดูแลระบบ");
  }
  await clearAttempts(person);
  return { success: true };
}

async function recover(person: string, code: string, password: string) {
  const invalid = () => new WorkspaceError(400, "รหัสกู้บัญชีไม่ถูกต้องหรือหมดอายุ");
  if (!/^\d{6}$/.test(code)) throw invalid();
  const claim = await rpc<string | null>("workspace_claim_code", {
    person, mode: "recovery", digest: await codeHash(person, code, "recovery"),
  });
  if (!claim) throw invalid();
  const account = await rpc<string | null>("workspace_recovery_account", { person, claim });
  if (!account) throw invalid();
  await api("/auth/v1/admin/users/" + account, { method: "PUT", body: { password } });
  if (!await rpc<boolean>("workspace_finish_recovery", { person, claim, account })) {
    throw new WorkspaceError(409, "กู้บัญชีไม่สำเร็จ กรุณาติดต่อผู้ดูแลระบบ");
  }
  await clearAttempts(person);
  return { success: true };
}

function authenticate(email: string, password: string) {
  return api<AuthSession>("/auth/v1/token?grant_type=password", {
    method: "POST", usePublicKey: true, body: { email, password },
  });
}

function wasAuthRejected(error: unknown) {
  return error instanceof WorkspaceError && [400, 401, 403, 422].includes(error.status);
}

async function changePassword(request: Request, body: Record<string, unknown>) {
  const person = await currentPerson(request);
  const password = passwordInput(body.password);
  const current = body.currentPassword;
  if (typeof current !== "string" || !current || current.length > 256) {
    throw new WorkspaceError(400, "กรุณากรอกรหัสผ่านปัจจุบัน");
  }
  if (current === password) throw new WorkspaceError(400, "กรุณาใช้รหัสผ่านใหม่");
  const [account] = await rpc<AuthAccount[]>("workspace_login_account", { person: person.id });
  if (!account || account.id !== person.user_id) throw new WorkspaceError(409, "บัญชียังไม่พร้อมเปลี่ยนรหัสผ่าน");
  let proof: AuthSession;
  try {
    proof = await authenticate(account.email, await authPassword(person.id, current, true));
  } catch (error) {
    if (wasAuthRejected(error)) throw new WorkspaceError(400, "รหัสผ่านปัจจุบันไม่ถูกต้อง");
    throw error;
  }
  if (proof.user?.id !== account.id) throw new WorkspaceError(403, "บัญชีไม่ตรงกับผู้ใช้งาน");
  try {
    await api("/auth/v1/user", {
      method: "PUT", usePublicKey: true, bearer: proof.access_token, body: { password: await authPassword(person.id, password) },
    });
    if (!await rpc<boolean>("workspace_password_changed", { person: person.id, account: account.id })) {
      throw new WorkspaceError(409, "บันทึกสถานะบัญชีไม่สำเร็จ กรุณาเข้าสู่ระบบอีกครั้ง");
    }
    await clearAttempts(person.id);
  } finally {
    await api("/auth/v1/logout?scope=local", {
      method: "POST", usePublicKey: true, bearer: proof.access_token,
    }).catch(() => {});
  }
  return { success: true };
}

async function handle(request: Request) {
  const body = await request.json() as Record<string, unknown>;
  if (!body || typeof body !== "object") throw new WorkspaceError(400, "ข้อมูลคำขอไม่ถูกต้อง");
  switch (body.action) {
    case "directory": {
      const rows = await api<Pick<Person, "id" | "display_name" | "position">[]>(
        "/rest/v1/workspace_people?select=id,display_name,position&enabled=is.true&order=display_name",
      );
      return { success: true, people: rows };
    }
    case "me":
      return { success: true, person: await currentPerson(request) };
    case "admin-directory":
      await currentPerson(request, true);
      await rpc("workspace_sync_people");
      return { success: true, people: await api<Person[]>(
        "/rest/v1/workspace_people?select=" + personFields + "&order=display_name",
      ) };
    case "calendar-write":
      return await calendarWrite(request, body);
    case "agenda":
    case "event-create":
    case "event-update":
    case "event-archive":
    case "holiday-save":
    case "holiday-delete":
    case "plan-list":
    case "plan-create":
    case "plan-update":
    case "plan-complete":
    case "plan-reorder":
    case "plan-delete":
      return await workspaceAgenda(request, body);
    case "change-password":
      return await changePassword(request, body);
    case "dashboard":
    case "tasks":
    case "task-detail":
    case "task-status":
    case "task-create":
    case "task-update":
    case "task-archive":
      return await workspaceTasks(request, body);
  }
  if (typeof body.action === "string" && body.action.startsWith("project-")) return await workspaceProjects(request, body);
  if (typeof body.action === "string" && (body.action.startsWith("note-") ||
    body.action.startsWith("notification-") || body.action === "global-search")) {
    return await workspaceProductivity(request, body);
  }
  if (typeof body.action === "string" && (body.action.startsWith("team-") || body.action === "performance-report")) {
    return await workspaceTeam(request, body);
  }

  const person = typeof body.person === "string" ? body.person : "";
  if (!uuidPattern.test(person)) throw new WorkspaceError(400, "กรุณาเลือกชื่อเจ้าหน้าที่");
  switch (body.action) {
    case "issue":
    case "issue-recovery": {
      const admin = await currentPerson(request, true);
      const code = randomCode();
      const mode = body.action === "issue-recovery" ? "recovery" : "activation";
      if (!await rpc<boolean>("workspace_issue_code", {
        person, issuer: admin.user_id, mode, digest: await codeHash(person, code, mode),
      })) {
        throw new WorkspaceError(409, "ไม่สามารถออกรหัสสำหรับบัญชีนี้ได้ในขณะนี้");
      }
      return { success: true, code, expiresIn: 600 };
    }
    case "revoke-code": {
      const admin = await currentPerson(request, true);
      const changed = await rpc<boolean>("workspace_revoke_code", { person, actor: admin.user_id });
      if (!changed) throw new WorkspaceError(409, "เจ้าหน้าที่กำลังเปิดใช้งานบัญชี");
      return { success: true };
    }
    case "set-access": {
      const admin = await currentPerson(request, true);
      if (typeof body.role !== "string" || !["member", "manager", "admin"].includes(body.role)
        || typeof body.enabled !== "boolean") {
        throw new WorkspaceError(400, "ข้อมูลสิทธิ์ไม่ถูกต้อง");
      }
      if (!await rpc<boolean>("workspace_set_access", {
        person, actor: admin.user_id, next_role: body.role, next_enabled: body.enabled,
      })) throw new WorkspaceError(403, "ไม่สามารถเปลี่ยนสิทธิ์บัญชีนี้ได้");
      return { success: true };
    }
    case "activate":
      return await activate(person, String(body.code ?? ""), await authPassword(person, passwordInput(body.password)),
        typeof body.bootstrap === "string" ? body.bootstrap : undefined);
    case "recover":
      return await recover(person, String(body.code ?? ""), await authPassword(person, passwordInput(body.password)));
    case "login": {
      const password = body.password;
      if (typeof password !== "string" || !password || password.length > 256) {
        throw new WorkspaceError(400, "กรุณากรอกรหัสผ่าน");
      }
      const [account] = await rpc<AuthAccount[]>("workspace_login_account", { person });
      try {
        // Perform the same Auth request for a name whose account is still pending.
        const credential = await authPassword(person, password, true);
        const session = await authenticate(account?.email ?? ("staff-" + person + "@workspace.invalid"), credential);
        if (!account) throw new WorkspaceError(401, "เข้าสู่ระบบไม่ได้");
        if (password.length < 12) await clearAttempts(person);
        return { success: true, session };
      } catch (error) {
        if (wasAuthRejected(error)) {
          throw new WorkspaceError(401, "ชื่อหรือรหัสผ่านไม่ถูกต้อง หรือบัญชียังไม่เปิดใช้งาน");
        }
        throw error;
      }
    }
    default:
      throw new WorkspaceError(400, "ไม่รู้จักคำสั่ง");
  }
}

export async function serve(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && !allowedOrigin(origin)) throw new WorkspaceError(403, "ไม่อนุญาตเว็บไซต์นี้");
    if (request.method === "OPTIONS") return jsonResponse(request, 204);
    if (request.method !== "POST") throw new WorkspaceError(405, "ไม่รองรับคำขอนี้");
    return jsonResponse(request, 200, await handle(request));
  } catch (error) {
    if (error instanceof SyntaxError) return jsonResponse(request, 400, { success: false, message: "ข้อมูลคำขอไม่ถูกต้อง" });
    const status = error instanceof WorkspaceError ? error.status : 503;
    const message = error instanceof WorkspaceError ? error.message : "ระบบขัดข้อง กรุณาลองอีกครั้ง";
    return jsonResponse(request, status, { success: false, message });
  }
}

Deno.serve(serve);
